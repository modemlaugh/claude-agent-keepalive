#!/bin/sh
# tests bin/live-check.sh: how it starts its sessions and how it judges their
# numbers. a stand-in for claude answers each session at once with made-up
# numbers, so no session starts, no login is needed and nothing is paid.
#
# needs: python3.
# run: bin/test-live-check.sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
exec python3 -I - "$here" <<'PY'
import importlib.util
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

BIN = pathlib.Path(sys.argv[1])
SCRIPT = BIN / 'live-check.sh'
PLUGIN = str(BIN.parent / 'agent-keepalive')

# the stand-in. it reads what to make up from scenario.json in the folder that
# holds the login, by the name of the run's folder, and notes each call there.
FAKE = r'''#!/usr/bin/env python3
import json, os, pathlib, sys, time
config = pathlib.Path(os.environ['CLAUDE_CONFIG_DIR'])
if sys.argv[1:3] == ['auth', 'status']:
    sys.exit(0 if (config / 'login').exists() else 1)
run = pathlib.Path.cwd()
args = sys.argv[1:]
with open(config / 'calls.jsonl', 'a') as calls:
    calls.write(json.dumps({'run': run.name, 'args': args, 'env': dict(os.environ), 'pid': os.getpid(),
                            'job': (run / 'job.sh').read_text(), 'words': (run / 'words.txt').read_text()}) + '\n')
scenario = json.loads((config / 'scenario.json').read_text()).get(run.name, {})
if scenario.get('sleep'):
    time.sleep(scenario['sleep'])
dirs = [args[i + 1] for i, a in enumerate(args) if a == '--plugin-dir']
plugins = [{'name': 'live-check-probe' if d.endswith('probe') else 'agent-keepalive', 'path': d} for d in dirs]
plugins += scenario.get('more_plugins', [])
print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 's', 'claude_code_version': '9.9.9',
                  'model': 'claude-sonnet-9', 'plugins': plugins}), flush=True)
wait = int((run / 'job.sh').read_text().split()[1]) * 1000
steps, now = [], 1000000

def step(helper, read, write, gap=1000):
    global now
    now += gap
    steps.append({'helper': helper, 'start': now, 'end': now + 2000,
                  'usage': {'read': read, 'write': write, 'input': 2, 'output': 50,
                            'write1h': scenario.get('write1h', 0)}})
    now += 2000

step(None, 0, 20000)
step('h1', 9000, 100)
step('h1', 9100, 29000)
step('h1', 39000, 800)
before = steps[-1]['start']
step('h1', scenario.get('next_read', 39800 if len(dirs) == 2 else 9000), 200,
     gap=1000 if scenario.get('no_wait') else wait)
for _ in range(scenario.get('more_steps', 0)):
    step('h1', 39900, 50)
step('h1', 40000, 50)
step(None, 20000, 100)
pathlib.Path(os.environ['LIVE_CHECK_OUT']).write_text(''.join(json.dumps(s) + '\n' for s in steps))
if len(dirs) == 2:
    default = [{'after': 270, 'read': 39800}, {'after': 540, 'read': 39810}]
    logs = pathlib.Path(os.environ['CLAUDE_CODE_PLUGIN_CACHE_DIR']) / 'data/agent-keepalive-inline/logs'
    logs.mkdir(parents=True)
    lines = []
    for ping in scenario.get('pings', default[:2 if wait > 500000 else 1]):
        at = before + int(ping['after'] * 1000)
        line = {'v': 1, 'event': 'ping', 'helper': ping.get('helper', 'h1'), 'launchAt': at, 'requestAt': at + 20}
        if 'failed' in ping:
            line.update(outcome='failed', reason=ping['failed'])
        else:
            line.update(read=ping['read'], write=0, input=80, output=ping.get('output', 1))
        lines.append(line)
    (logs / 's.jsonl').write_text(''.join(json.dumps(x) + '\n' for x in lines))
subtype = scenario.get('subtype', 'success')
print(json.dumps({'type': 'result', 'subtype': subtype, 'is_error': subtype != 'success',
                  'total_cost_usd': 0.25}))
'''


class LiveCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.config = self.tmp / 'config'
        self.config.mkdir()
        (self.config / 'login').write_text('')
        self.fake = self.tmp / 'claude'
        self.fake.write_text(FAKE)
        self.fake.chmod(0o755)
        self.env = dict(os.environ, CLAUDE_CONFIG_DIR=str(self.config), TMPDIR=str(self.tmp))

    def check(self, scenario=None, env=None, args=None):
        (self.config / 'scenario.json').write_text(json.dumps(scenario or {}))
        done = subprocess.run([str(SCRIPT)] + (args if args is not None else [str(self.fake)]),
                              env=env or self.env, capture_output=True, text=True, timeout=60)
        self.out = done.stdout + done.stderr
        return done.returncode

    def calls(self):
        path = self.config / 'calls.jsonl'
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def line(self, number):
        found = re.findall(r'^check %d .*$' % number, self.out, re.M)
        self.assertEqual(len(found), 1, self.out)
        return found[0]

    def verdicts(self, *wanted):
        got = [re.search(r': (passed|failed|not measured)', self.line(n)).group(1) for n in range(1, 6)]
        self.assertEqual(got, list(wanted), self.out)

    # -- refusals --

    def test_refuses_without_a_configuration_folder(self):
        env = dict(self.env)
        del env['CLAUDE_CONFIG_DIR']
        self.assertEqual(self.check(env=env), 2, self.out)
        self.assertIn('CLAUDE_CONFIG_DIR is not set', self.out)
        self.assertEqual(self.check(env=dict(self.env, CLAUDE_CONFIG_DIR=str(self.tmp / 'none'))), 2, self.out)
        self.assertEqual(self.calls(), [])

    def test_refuses_without_a_login(self):
        (self.config / 'login').unlink()
        # a key in the caller's environment is not the folder's login
        self.assertEqual(self.check(env=dict(self.env, ANTHROPIC_API_KEY='made-up')), 2, self.out)
        self.assertIn('no login', self.out)
        self.assertEqual(self.calls(), [])

    # -- the sessions --

    def test_all_pass(self):
        env = dict(self.env, ANTHROPIC_API_KEY='made-up', CLAUDE_CODE_PROMPT_CACHE_TTL='1h',
                   CLAUDE_CODE_SOMETHING='1', DISABLE_PROMPT_CACHING='1')
        self.assertEqual(self.check(env=env), 0, self.out)
        self.verdicts('passed', 'passed', 'passed', 'passed', 'passed')
        self.assertLess(self.out.index('at most 5 dollars'), self.out.index('check 1 '))
        self.assertIn('9.9.9', self.out)
        self.assertIn('39802', self.line(1))
        self.assertIn('39800', self.line(1))
        calls = {c['run']: c for c in self.calls()}
        self.assertEqual(sorted(calls), ['every-tool', 'limited-tools', 'pair-with', 'pair-without',
                                         'without-plugin'])
        for name, call in calls.items():
            env, args = call['env'], call['args']
            self.assertEqual(env['CLAUDE_CONFIG_DIR'], str(self.config))
            self.assertEqual(env['CLAUDE_CODE_PROMPT_CACHE_TTL'], '5m')
            self.assertNotIn('ANTHROPIC_API_KEY', env)
            self.assertNotIn('CLAUDE_CODE_SOMETHING', env)
            self.assertNotIn('DISABLE_PROMPT_CACHING', env)
            self.assertEqual(args[args.index('--setting-sources') + 1], 'project,local')
            self.assertEqual(PLUGIN in args, 'without' not in name, name)
        # a plugin store of its own for each run, so that no stored ping time counts
        folders = {c['env']['CLAUDE_CODE_PLUGIN_CACHE_DIR'] for c in calls.values()}
        self.assertEqual(len(folders), 5)
        for folder in folders:
            self.assertNotIn(str(self.config), folder)
        # no two runs with the same words
        self.assertEqual(len({c['words'] for c in calls.values()}), 5)
        limited = calls['limited-tools']['args']
        agents = json.loads(limited[limited.index('--agents') + 1])
        (kind, agent), = agents.items()
        self.assertEqual(agent['tools'], ['Read', 'Bash'])
        self.assertIn(kind, limited[limited.index('-p') + 1])
        self.assertIn('sleep 575', calls['every-tool']['job'])
        self.assertIn('sleep 290', calls['pair-with']['job'])

    def test_the_limits_stay_under_five_dollars(self):
        # with the pair run twice: the most sessions that one start can make
        self.check({'pair-with': {'more_steps': 1}})
        limits = [float(c['args'][c['args'].index('--max-budget-usd') + 1]) for c in self.calls()]
        self.assertEqual(len(limits), 7)
        self.assertLess(sum(limits), 4.5)

    # -- checks 1 and 2 --

    def test_a_ping_that_reads_little_fails(self):
        late = {'pings': [{'after': 270, 'read': 39800}, {'after': 540, 'read': 9000}]}
        self.assertEqual(self.check({'every-tool': late}), 1)
        self.verdicts('failed', 'passed', 'passed', 'passed', 'passed')
        self.assertIn('9000', self.line(1))

    def test_nine_tenths_is_the_line(self):
        # the context is 39802: 35822 is just at nine tenths, 35821 just under
        self.check({'every-tool': {'next_read': 35822}, 'limited-tools': {'next_read': 35821}})
        self.verdicts('passed', 'failed', 'passed', 'passed', 'passed')

    def test_one_ping_is_not_enough(self):
        self.check({'limited-tools': {'pings': [{'after': 270, 'read': 39800}]}})
        self.verdicts('passed', 'failed', 'passed', 'not measured', 'passed')

    def test_no_ping_fails(self):
        none = {'pings': [], 'next_read': 9000}
        self.assertEqual(self.check({'every-tool': none, 'limited-tools': none}), 1)
        self.verdicts('failed', 'failed', 'passed', 'not measured', 'passed')
        self.assertIn('time between the pings of a wait: none;', self.line(4))

    def test_a_failed_ping_fails(self):
        self.check({'every-tool': {'pings': [{'after': 270, 'read': 39800}, {'after': 540, 'failed': 'api-error'}]}})
        self.assertIn(': failed', self.line(1))
        self.assertIn('api-error', self.line(1))

    def test_a_ping_of_another_helper_or_after_the_wait_does_not_count(self):
        pings = [{'after': 270, 'read': 39800}, {'after': 300, 'read': 39800, 'helper': 'other'},
                 {'after': 900, 'read': 39800}]
        self.check({'every-tool': {'pings': pings}})
        self.assertIn(': failed', self.line(1))

    # -- check 3 --

    def test_without_the_plugin_half_is_the_line(self):
        self.check({'without-plugin': {'next_read': 19900}})
        self.verdicts('passed', 'passed', 'passed', 'passed', 'passed')
        self.check({'without-plugin': {'next_read': 19901}})
        self.verdicts('passed', 'passed', 'failed', 'passed', 'passed')

    # -- check 4 --

    def test_a_ping_that_writes_two_tokens_fails(self):
        pings = [{'after': 270, 'read': 39800}, {'after': 540, 'read': 39800, 'output': 2}]
        self.check({'every-tool': {'pings': pings}})
        self.verdicts('passed', 'passed', 'passed', 'failed', 'passed')

    def test_a_second_ping_that_comes_early_fails(self):
        for second, verdict in ((529.9, 'failed'), (530, 'passed')):
            pings = [{'after': 270, 'read': 39800}, {'after': second, 'read': 39800}]
            self.check({'every-tool': {'pings': pings}})
            self.assertIn(': ' + verdict, self.line(4))

    # -- check 5 --

    def test_the_pair_runs_once_more_when_the_model_took_another_number_of_steps(self):
        self.assertEqual(self.check({'pair-without': {'more_steps': 1}}), 0, self.out)
        self.assertEqual(sorted(c['run'] for c in self.calls() if c['run'].startswith('pair')),
                         ['pair-with', 'pair-with-2', 'pair-without', 'pair-without-2'])
        self.verdicts('passed', 'passed', 'passed', 'passed', 'passed')

    def test_steps_that_differ_twice_are_not_measured(self):
        more = {'more_steps': 1}
        self.assertEqual(self.check({'pair-with': more, 'pair-with-2': more}), 1, self.out)
        self.verdicts('passed', 'passed', 'passed', 'passed', 'not measured')

    def test_a_pair_without_a_ping_is_not_measured(self):
        self.assertEqual(self.check({'pair-with': {'pings': []}}), 1, self.out)
        self.verdicts('passed', 'passed', 'passed', 'passed', 'not measured')

    # -- runs that give no numbers --

    def not_measured(self, scenario, words):
        self.assertEqual(self.check({'every-tool': scenario}), 1, self.out)
        self.verdicts('not measured', 'passed', 'passed', 'not measured', 'passed')
        self.assertIn(words, self.line(1))

    def test_the_cost_limit(self):
        self.not_measured({'subtype': 'error_max_budget_usd'}, 'cost limit')

    def test_an_error(self):
        self.not_measured({'subtype': 'error_during_execution'}, 'error')

    def test_an_installed_copy_of_the_plugin(self):
        more = {'more_plugins': [{'name': 'agent-keepalive', 'path': '/installed/agent-keepalive'}]}
        self.not_measured(more, 'start event')
        self.assertEqual(self.check({'without-plugin': more}), 1, self.out)
        self.assertIn('start event', self.line(3))

    def test_a_helper_that_did_not_wait(self):
        self.not_measured({'no_wait': True}, 'did not wait')

    def test_the_one_hour_cache(self):
        self.not_measured({'write1h': 100}, 'one-hour')

    def module(self):
        spec = importlib.util.spec_from_file_location('live_check', BIN / 'live-check.py')
        live = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(live)
        return live

    def test_stopping_a_session_that_just_ended_is_no_error(self):
        # macOS says "not permitted", not "no such process", until the ended session is waited for
        ended = subprocess.Popen(['true'], start_new_session=True)
        time.sleep(1)
        self.module().stop(ended)
        self.assertEqual(ended.wait(timeout=5), 0)

    def test_a_session_that_does_not_end_is_stopped(self):
        live = self.module()
        (self.config / 'scenario.json').write_text(json.dumps({'every-tool': {'sleep': 30}}))
        before = time.monotonic()
        run = live.session(str(self.fake), live.EVERY._replace(timeout=2), self.tmp,
                           {'CLAUDE_CONFIG_DIR': str(self.config), 'PATH': os.environ['PATH']})
        self.assertLess(time.monotonic() - before, 20)
        self.assertIn('did not end', run['problem'])

    def test_a_stopped_check_leaves_no_session_running(self):
        (self.config / 'scenario.json').write_text(json.dumps(
            {name: {'sleep': 40} for name in
             ('every-tool', 'limited-tools', 'without-plugin', 'pair-with', 'pair-without')}))
        check = subprocess.Popen([str(SCRIPT), str(self.fake)], env=self.env,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 20
        while len(self.calls()) < 5 and time.monotonic() < deadline:
            time.sleep(0.1)
        pids = [c['pid'] for c in self.calls()]
        self.assertEqual(len(pids), 5)
        check.send_signal(signal.SIGTERM)
        self.assertNotEqual(check.wait(timeout=20), 0)

        def alive(pid):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return False
            return True

        deadline = time.monotonic() + 10
        while any(map(alive, pids)) and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual([p for p in pids if alive(p)], [])


sys.dont_write_bytecode = True
unittest.main(argv=['test-live-check'], verbosity=2)
PY

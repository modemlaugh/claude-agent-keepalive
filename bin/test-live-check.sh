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
from unittest import mock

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

def change(record, name):
    # the scenario's other values for a record: "gone" takes the field away.
    for key, value in scenario.get(name, {}).items():
        record[key] = value
        if value == 'gone':
            del record[key]
    return record

print(json.dumps(change({'type': 'system', 'subtype': 'init', 'session_id': 's', 'claude_code_version': '9.9.9',
                         'model': 'claude-sonnet-9', 'plugins': plugins}, 'start')), flush=True)
wait = int((run / 'job.sh').read_text().split()[1]) * 1000
steps, now = [], 1000000

def step(helper, read, write, gap=1000):
    global now
    now += gap
    usage = {'read': read, 'write': write, 'input': 2, 'output': 50, 'write1h': scenario.get('write1h', 0)}
    line = {'helper': helper, 'start': now, 'end': now + 2000, 'usage': usage}
    if helper:
        change(usage, 'usage')
        change(line, 'request')
    steps.append(line)
    now += 2000

step(None, 0, 20000)
for read, write in scenario.get('before', [[9000, 100], [9100, 29000], [39000, 800]]):
    step('h1', read, write)
before = now - 2000
if scenario.get('second_helper'):
    steps.append(dict(steps[-1], helper='h2'))
step('h1', scenario.get('next_read', 39800 if len(dirs) == 2 else 9000), 200,
     gap=1000 if scenario.get('no_wait') else wait + 1000 * scenario.get('late', 0))
for _ in range(scenario.get('more_steps', 0)):
    step('h1', 39900, 50)
step('h1', 40000, 50)
step(None, 20000, 100)
pathlib.Path(os.environ['LIVE_CHECK_OUT']).write_text(
    scenario.get('steps_file', ''.join(json.dumps(s) + '\n' for s in steps)))
if len(dirs) == 2 and not scenario.get('no_log'):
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
        lines.append(change(line, 'ping'))
    (logs / 's.jsonl').write_text(scenario.get('log_file', ''.join(json.dumps(x) + '\n' for x in lines)))
subtype = scenario.get('subtype', 'success')
print(json.dumps(change({'type': 'result', 'subtype': subtype, 'is_error': subtype != 'success',
                         'total_cost_usd': 0.25}, 'result')))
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

    def test_refuses_when_the_login_check_takes_too_long(self):
        live = self.module()
        slow = subprocess.TimeoutExpired(['claude'], 60)
        folder = self.tmp / 'runs'
        folder.mkdir()
        with mock.patch.object(live.subprocess, 'run', side_effect=slow), \
                mock.patch.dict(os.environ, self.env), mock.patch.object(tempfile, 'tempdir', str(folder)), \
                mock.patch('sys.stderr') as said, self.assertRaises(SystemExit) as end:
            live.main([str(self.fake)])
        self.assertEqual(end.exception.code, 2)
        self.assertIn('login', ''.join(call.args[0] for call in said.write.call_args_list))
        self.assertEqual(list(folder.iterdir()), [])

    def test_refuses_a_binary_that_does_not_run(self):
        self.fake.write_bytes(b'\x00\x01 no program')
        self.assertEqual(self.check(), 2, self.out)
        self.assertNotIn('Traceback', self.out)
        self.assertEqual(list(self.tmp.glob('agent-keepalive-live-check-*')), [])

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

    def test_the_longest_path_is_under_fifteen_minutes(self):
        live = self.module()
        login, stopping = 60, 10   # the time limits of the login check and of stop()
        longest = max([run.timeout + stopping for run in (live.EVERY, live.LIMITED_RUN, live.WITHOUT)]
                      + [2 * (max(run.timeout for run in live.PAIR) + stopping)])
        self.assertLess(login + longest, 900)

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

    def test_pings_that_did_not_run_have_no_numbers_to_pass_with(self):
        failed = {'pings': [{'after': 270, 'failed': 'api-error'}, {'after': 540, 'failed': 'api-error'}]}
        self.check({'every-tool': failed, 'limited-tools': failed})
        self.verdicts('failed', 'failed', 'passed', 'not measured', 'passed')
        self.check({'every-tool': failed})
        self.verdicts('failed', 'passed', 'passed', 'not measured', 'passed')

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

    def test_an_error_that_is_called_success(self):
        self.not_measured({'result': {'is_error': True}}, 'ended with an error')
        self.assertNotIn('success', self.line(1))

    def test_the_file_is_in_the_last_message_before_the_wait(self):
        # a ping does not read that message, so its numbers would look like a lost cache
        for before in ([9000, 5000], [14000, 60], [14060, 20000]), ([9000, 5000], [14000, 10000], [24000, 10000]):
            self.not_measured({'before': before, 'next_read': 14060}, 'no short command')

    def test_the_helper_ran_nothing_before_the_wait(self):
        self.not_measured({'before': [[9000, 5000], [14000, 20000]]}, 'no short command')
        self.not_measured({'before': [[9000, 25000]]}, 'no short command')

    def test_the_file_was_not_read(self):
        self.assertEqual(self.check({'without-plugin': {
            'before': [[9000, 5000], [14000, 60], [14060, 60]], 'next_read': 9000}}), 1)
        self.verdicts('passed', 'passed', 'not measured', 'passed', 'passed')
        self.assertIn('file is not in the context', self.line(3))

    def test_a_file_in_fewer_tokens_and_another_head_still_count(self):
        # one token for each word and line number, with a small head and with a large one
        for head in 2000, 30000:
            self.check({'every-tool': {'before': [[0, head], [head, 7020], [head + 7020, 90]],
                                       'pings': [{'after': 270, 'read': head + 7060}, {'after': 540, 'read': head + 7060}],
                                       'next_read': head + 7060}})
            self.verdicts('passed', 'passed', 'passed', 'passed', 'passed')

    def test_counts_of_zero_never_pass(self):
        zero = {'usage': {'read': 0, 'write': 0, 'input': 0}, 'pings': [{'after': 270, 'read': 0}, {'after': 540, 'read': 0}]}
        self.not_measured(zero, 'no token counts')

    def test_a_request_without_token_counts(self):
        self.not_measured({'request': {'usage': None}}, 'no token counts')
        self.not_measured({'request': {'usage': 'gone'}}, 'no token counts')

    def test_not_one_helper(self):
        self.not_measured({'second_helper': True}, '2 helpers')
        self.not_measured({'request': {'helper': None}}, '0 helpers')

    def test_a_wait_that_took_much_longer(self):
        self.not_measured({'late': 900, 'next_read': 0}, 'took 1475 s')
        self.not_measured({'late': 31}, 'took 606 s')
        self.check({'every-tool': {'late': 29}})
        self.verdicts('passed', 'passed', 'passed', 'passed', 'passed')

    def test_a_lost_cache_fails_whatever_the_log_says(self):
        # a plugin that does not know the new version sends no ping, and can log nothing
        for scenario, words in ({'no_log': True}, 'log was not found'), ({'log_file': '7\n'}, 'a form that this script does not know'):
            self.assertEqual(self.check({'every-tool': dict(scenario, next_read=9000)}), 1)
            self.verdicts('failed', 'passed', 'passed', 'not measured', 'passed')
            self.assertIn('context 39802 tokens', self.line(1))
            self.assertIn('the next request read 9000', self.line(1))
            self.assertIn(words, self.line(1))
            self.assertIn(words, self.line(4))

    def test_a_pair_whose_log_cannot_be_read_is_not_measured(self):
        for scenario, words in ({'no_log': True}, 'log was not found'), ({'log_file': '7\n'}, 'a form that this script does not know'):
            self.assertEqual(self.check({'pair-with': scenario}), 1)
            self.verdicts('passed', 'passed', 'passed', 'passed', 'not measured')
            self.assertIn(words, self.line(5))

    def test_no_log_is_not_the_same_as_no_ping(self):
        self.not_measured({'no_log': True}, 'log was not found')
        self.assertIn('the next request read 39800', self.line(1))
        self.check({'every-tool': {'log_file': '{"v": 1, "event": "stop", "helper": "h1", "reason": "cold"}\n',
                                   'next_read': 9000}})
        self.verdicts('failed', 'passed', 'passed', 'not measured', 'passed')

    def test_a_form_that_the_script_does_not_know(self):
        for scenario in (
                {'start': {'plugins': ['agent-keepalive', 'live-check-probe']}},
                {'start': {'plugins': None}}, {'start': {'plugins': 'gone'}},
                {'more_plugins': [{'name': 'agent-keepalive', 'path': None}]},
                {'usage': {'read': 'gone'}}, {'usage': {'read': None}}, {'usage': {'write': '800'}},
                {'usage': {'read': float('nan')}}, {'ping': {'read': float('inf')}},
                {'request': {'start': None}}, {'request': {'end': 'gone'}}, {'request': {'helper': 'gone'}},
                {'request': {'helper': ['h1']}}, {'request': {'usage': [1, 2]}},
                {'steps_file': 'no json\n'}, {'steps_file': '[1, 2]\n'},
                {'ping': {'read': None}}, {'ping': {'read': 'gone'}}, {'ping': {'output': 'one'}},
                {'ping': {'output': 'gone'}}, {'ping': {'requestAt': None}}, {'ping': {'event': 'gone'}},
                {'log_file': 'no json\n'}, {'log_file': '[1, 2]\n'}):
            with self.subTest(scenario=scenario):
                self.not_measured(scenario, 'form that this script does not know')
                self.assertNotIn('Traceback', self.out)

    def test_a_start_event_without_plugins_does_not_show_that_none_was_loaded(self):
        self.assertEqual(self.check({'without-plugin': {'start': {'plugins': 'gone'}}}), 1, self.out)
        self.verdicts('passed', 'passed', 'not measured', 'passed', 'passed')

    def test_every_session_in_a_form_that_the_script_does_not_know(self):
        names = {'start': {'plugins': ['agent-keepalive']}}
        self.assertEqual(self.check({name: names for name in (
            'every-tool', 'limited-tools', 'without-plugin', 'pair-with', 'pair-without')}), 1, self.out)
        self.verdicts(*['not measured'] * 5)

    def test_a_cost_that_is_no_number(self):
        self.assertEqual(self.check({'every-tool': {'result': {'total_cost_usd': 'a lot'}}}), 0, self.out)
        self.assertIn('at least 1.00 dollars', self.out)

    def test_a_check_prints_one_line(self):
        self.not_measured({'result': {'is_error': True, 'subtype': 'error\nof two lines'}}, 'error of two lines')

    def test_a_character_that_cannot_be_printed(self):
        self.not_measured({'result': {'is_error': True, 'subtype': 'odd \ud800 name'}}, 'odd ')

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

    # python 3.15 can raise TimeoutExpired long before the limit, for a process that has ended.
    def test_a_timeout_that_comes_too_early_is_none(self):
        live = self.module()
        wait = subprocess.Popen.wait
        early = []

        def too_early(process, timeout=None):
            if len(early) < 3:
                early.append(timeout)
                raise subprocess.TimeoutExpired(process.args, timeout)
            return wait(process, timeout)

        process = subprocess.Popen(['sleep', '0.3'])
        with mock.patch.object(subprocess.Popen, 'wait', too_early):
            self.assertTrue(live.ended_in_time(process, 20))
        self.assertEqual((len(early), process.returncode), (3, 0))
        self.assertTrue(all(0 < timeout <= 20 for timeout in early))

    def test_only_the_clock_says_that_the_time_is_over(self):
        live = self.module()
        process = subprocess.Popen(['sleep', '20'])
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        began = time.monotonic()
        self.assertFalse(live.ended_in_time(process, 0.5))
        self.assertGreaterEqual(time.monotonic() - began, 0.5)

    def test_a_session_with_a_timeout_that_comes_too_early_has_its_numbers(self):
        live = self.module()
        wait = subprocess.Popen.wait
        early = []

        def too_early(process, timeout=None):
            if not early:
                early.append(timeout)
                raise subprocess.TimeoutExpired(process.args, timeout)
            return wait(process, timeout)

        with mock.patch.object(subprocess.Popen, 'wait', too_early):
            self.assertFalse(live.run_session(str(self.fake), live.EVERY, self.tmp / 'every-tool', dict(self.env)))
        self.assertEqual(len(early), 1)

    def test_a_session_that_cannot_be_started(self):
        run = self.module().session(str(self.tmp / 'none'), self.module().EVERY, self.tmp, {})
        self.assertIn('could not be run', run['problem'])

    def test_a_check_stopped_while_its_sessions_start_leaves_none_running(self):
        (self.config / 'scenario.json').write_text(json.dumps(
            {name: {'sleep': 40} for name in
             ('every-tool', 'limited-tools', 'without-plugin', 'pair-with', 'pair-without')}))
        # each start takes half a second longer to come back, and notes the session's id first
        slow = '''
import importlib.util, subprocess, sys, time
spec = importlib.util.spec_from_file_location('live_check', sys.argv[1])
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
class Popen(subprocess.Popen):
    def __init__(self, command, **more):
        super().__init__(command, **more)
        if '-p' in command:
            with open(sys.argv[2], 'a') as pids:
                pids.write('%d\\n' % self.pid)
            time.sleep(0.5)
live.subprocess.Popen = Popen
live.main(sys.argv[3:])
'''
        for number in signal.SIGINT, signal.SIGTERM, signal.SIGHUP:
            with self.subTest(number=number):
                noted = self.tmp / ('pids-%d' % number)
                check = subprocess.Popen(
                    [sys.executable, '-I', '-B', '-c', slow, str(BIN / 'live-check.py'), str(noted), str(self.fake)],
                    env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                deadline = time.monotonic() + 20
                while not (noted.exists() and noted.read_text()) and time.monotonic() < deadline:
                    time.sleep(0.02)
                check.send_signal(number)
                self.assertEqual(check.wait(timeout=30), 128 + number)
                pids = [int(line) for line in noted.read_text().split()]
                self.assertTrue(pids)
                time.sleep(1)
                left = []
                for pid in pids:
                    try:
                        os.killpg(pid, signal.SIGKILL)
                        left.append(pid)
                    except OSError:
                        pass
                self.assertEqual(left, [])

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

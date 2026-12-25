#!/usr/bin/env python3
"""the sessions and the numbers of bin/live-check.sh, which says how to run it.

the tests use a stand-in for claude code, so they cannot notice when a new
version changes what the pings depend on: that a request made from a helper
reads the helper's cache, and renews it. this asks real sessions.

in each session the main conversation starts one helper. the helper reads a
file, runs "true", waits in one command, runs "true" again and reports. "the
context" is what its last request before the wait sent: read + write + input.

only numbers are judged: the token counts of each request, which the probe
plugin in live-check/probe writes, and the plugin's own log. no text of a
message is judged.
"""
import concurrent.futures
import glob
import json
import math
import os
import pathlib
import random
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from typing import NamedTuple

ROOT = pathlib.Path(__file__).resolve().parent.parent
PLUGIN = ROOT / 'agent-keepalive'
PROBE = ROOT / 'bin' / 'live-check' / 'probe'
MODEL = 'sonnet'
LIMITED = 'live-check-limited'
AGENTS = {LIMITED: {'description': 'Reads a file and runs commands, for the live check',
                    'prompt': 'You do the steps that you are given, one at a time, and nothing else.',
                    'tools': ['Read', 'Bash']}}

# seconds. two pings come at about 270 and 540 s: the long wait ends after the
# second and before what it renewed expires. one ping is enough to leave a
# trace, so the pair of check 5 waits for one, and can run twice in the time of
# the long runs.
LONG_WAIT, SHORT_WAIT = 575, 290
# a wait may take this much longer. a ping at 270 s has 30 s left before the cache
# expires: when the computer sleeps for longer, the cache can go by no fault of
# the plugin. in live runs a wait took less than 1 s more than it was asked to.
MAX_LATE = 30
# a ping must come this long after the one before it.
MIN_PING_GAP_MS = 260000
LOGIN_TIMEOUT = 60

# words in a line of the file that the helper reads. a tokenizer makes about one
# token of a word, or more, so the file adds at least this many for each line,
# whatever the model and however large its tools and system prompt are. in live
# runs a line was 36 to 38 tokens, and the step that ran "true" added about 100.
LINE_WORDS = 12


class Run(NamedTuple):
    name: str
    kind: str      # the helper's agent type
    plugin: bool   # with agent-keepalive
    wait: int      # seconds
    lines: int     # of the file the helper reads: 540 are about 20,000 tokens
    limit: float   # dollars, in API prices
    timeout: int   # seconds. with the login check, all of them stay under 15 minutes


EVERY = Run('every-tool', 'general-purpose', True, LONG_WAIT, 540, 0.90, 800)
LIMITED_RUN = Run('limited-tools', LIMITED, True, LONG_WAIT, 540, 0.90, 800)
WITHOUT = Run('without-plugin', 'general-purpose', False, LONG_WAIT, 540, 0.90, 800)
PAIR = (Run('pair-with', 'general-purpose', True, SHORT_WAIT, 10, 0.40, 400),
        Run('pair-without', 'general-purpose', False, SHORT_WAIT, 10, 0.40, 400))
# the limits of all seven sessions add to 4.30. a session can pass its limit by
# its last request: the rest of the 5 dollars is for that.

WORDS = ('river stone lamp orchard signal harbor velvet copper meadow lantern quarry ribbon saddle thimble '
         'walnut anchor basket candle dagger ember falcon garden hammer island jacket kettle ladder mirror '
         'needle olive pepper quilt rocket silver timber umbrella valley wagon yarn zephyr bridge cellar '
         'desert engine forest glacier hollow ivory jungle kernel lagoon marble nickel ocean pebble quartz '
         'raven summit tunnel').split()

# what a session gets of the caller's environment. nothing else: a key, a token
# or a cache setting of the caller's must not count.
KEPT = ('HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR',
        'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
        'all_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR')

# the sessions that run now, so that a stopped check can stop them. a session is
# started and noted under the lock. the main thread, where signals arrive, takes
# it only to stop: a second signal may take it again.
running = []
starting = threading.RLock()


# -- a session --

def prompt_of(run, folder):
    return ('Start exactly one subagent with the Agent tool: type %s, in the foreground (not in the '
            'background). Its whole task, one step after the other, with one tool call in each reply: '
            '1. read the file %s whole with the Read tool. 2. run the command "true" with the Bash tool. '
            '3. run the command "sh job.sh" with the Bash tool, in the foreground, with timeout 600000. '
            '4. run the command "true" with the Bash tool. 5. reply done. When it is back, reply done.'
            % (run.kind, folder / 'words.txt'))


def ended_in_time(process, seconds):
    """waits for a session, and returns whether it ended. only the clock says that the time is over:
    python 3.15 can raise TimeoutExpired as soon as a process has ended, when more than half of the
    time has passed (its wait takes the time that has passed off the limit once too often)."""
    end = time.monotonic() + seconds
    while True:
        try:
            process.wait(timeout=max(0, end - time.monotonic()))
            return True
        except subprocess.TimeoutExpired:
            if time.monotonic() >= end:
                return False
            time.sleep(0.01)


def stop(process):
    """ends a session and what it started: each session has a process group of its own."""
    for sign in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sign)
        except OSError:
            # no one is left. macOS says "not permitted", not "no such process", when the session
            # has ended and was not waited for yet.
            return
        ended_in_time(process, 5)


def session(binary, run, work, base_env):
    """runs one session in a folder of its own and returns its numbers. 'problem' says why there
    are none."""
    numbers = {'run': run, 'start': None, 'cost': None, 'problem': None}
    try:
        timed_out = run_session(binary, run, work / run.name, base_env)
        numbers['problem'] = read_run(run, work / run.name, timed_out, numbers)
    except Exception as error:
        # another version can print anything. every reader below may raise on what it does not
        # know: this run then has no numbers, and the other runs keep theirs.
        numbers['problem'] = '%s (%s: %s)' % (
            'the session could not be run' if isinstance(error, OSError)
            else 'its numbers have a form that this script does not know', type(error).__name__, error)
    return numbers


def run_session(binary, run, folder, base_env):
    """returns whether the session had to be stopped at its time limit."""
    folder.mkdir()
    (folder / 'words.txt').write_text(''.join(
        ' '.join(random.choice(WORDS) for _ in range(LINE_WORDS)) + '\n' for _ in range(run.lines)))
    # a script that waits: claude code can refuse a bare sleep.
    (folder / 'job.sh').write_text('sleep %d\necho job done\n' % run.wait)
    env = dict(base_env,
               CLAUDE_CODE_PROMPT_CACHE_TTL='5m',
               BASH_DEFAULT_TIMEOUT_MS='600000', BASH_MAX_TIMEOUT_MS='600000',
               # a plugin folder of its own: no installed plugin is seen, and the plugin's store and log
               # start empty, so that no ping time stored before counts.
               CLAUDE_CODE_PLUGIN_CACHE_DIR=str(folder / 'plugins'),
               LIVE_CHECK_OUT=str(folder / 'steps.jsonl'))
    command = [binary, '-p', prompt_of(run, folder), '--model', MODEL,
               '--output-format', 'stream-json', '--verbose',
               # without "user": the settings in the login's folder, cache settings too, do not count.
               '--setting-sources', 'project,local', '--strict-mcp-config',
               '--max-budget-usd', '%.2f' % run.limit, '--agents', json.dumps(AGENTS),
               '--plugin-dir', str(PROBE)]
    if run.plugin:
        command += ['--plugin-dir', str(PLUGIN)]
    command += ['--allowedTools', 'Agent', 'Read', 'Bash(true)', 'Bash(sh job.sh)']
    with open(folder / 'stream.jsonl', 'w') as out, open(folder / 'stderr.txt', 'w') as err:
        with starting:
            process = subprocess.Popen(command, cwd=folder, env=env, stdin=subprocess.DEVNULL,
                                       stdout=out, stderr=err, start_new_session=True)
            running.append(process)
        timed_out = not ended_in_time(process, run.timeout)
        if timed_out:
            stop(process)
        running.remove(process)
    return timed_out


# -- its numbers --

def json_lines(path):
    with open(path, encoding='utf-8', errors='replace') as file:
        return [json.loads(line) for line in file]


def events_of(path):
    """the events that a session printed. another program's words between them do no harm."""
    events = []
    with open(path, encoding='utf-8', errors='replace') as file:
        for line in file:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict):
                events.append(event)
    return events


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise TypeError('%s where a number should be' % type(value).__name__)
    return value


def sent(step):
    """what a request sent, in tokens."""
    return sum(number(step['usage'][part]) for part in ('read', 'write', 'input'))


def read_run(run, folder, timed_out, numbers):
    """adds the numbers of a session, from its start and result events, the probe's file and the
    plugin's log. returns the problem."""
    events = events_of(folder / 'stream.jsonl')
    start = next((e for e in events if e.get('type') == 'system' and e.get('subtype') == 'init'), None)
    result = next((e for e in reversed(events) if e.get('type') == 'result'), None)
    cost = (result or {}).get('total_cost_usd')
    numbers.update(start=start, cost=cost if isinstance(cost, (int, float)) else None)
    return problem_of(run, start, result, timed_out) or helper_numbers(run, folder, numbers)


def problem_of(run, start, result, timed_out):
    if timed_out:
        return 'the session did not end in %d s' % run.timeout
    if start is None:
        return 'the session did not start'
    mine = [os.path.realpath(p['path']) for p in start['plugins']
            if p['name'] == 'agent-keepalive' or str(p.get('source', '')).startswith('agent-keepalive@')]
    if mine != ([os.path.realpath(PLUGIN)] if run.plugin else []):
        return 'the start event shows %s of agent-keepalive: %s' % (
            'another copy' if mine else 'no copy', ', '.join(mine) or 'the plugin was not loaded')
    if result is None:
        return 'the session ended with no result'
    if result.get('subtype') == 'error_max_budget_usd':
        return 'stopped by the cost limit of %.2f dollars' % run.limit
    if result.get('is_error'):
        # an error of the API can come with the subtype "success".
        kind = result.get('subtype')
        return 'the session ended with an error%s: see stream.jsonl in its folder' % (
            '' if kind == 'success' else ' (%s)' % kind)
    return None


def helper_numbers(run, folder, numbers):
    """adds the context, the next request, the pings and the counts of requests. returns the problem."""
    steps = json_lines(folder / 'steps.jsonl') if (folder / 'steps.jsonl').exists() else []
    helpers = {s['helper'] for s in steps} - {None}
    if len(helpers) != 1:
        return '%d helpers made requests, not 1' % len(helpers)
    helper = helpers.pop()
    mine = [s for s in steps if s['helper'] == helper]
    if not all(s.get('usage') and sent(s) > 0 for s in mine):
        return 'a request of the helper has no token counts'
    if any(s['usage'].get('write1h') for s in mine):
        return 'the helper used the one-hour cache'
    gaps = [0] + [(later['start'] - earlier['end']) / 1000 for earlier, later in zip(mine, mine[1:])]
    waits = [i for i, gap in enumerate(gaps) if gap >= 0.9 * run.wait]
    if len(waits) != 1:
        return 'the helper did not wait %d s in one command' % run.wait
    at = waits[0]
    if gaps[at] > run.wait + MAX_LATE:
        return 'the wait took %d s, not %d: the computer slept, or was too busy' % (gaps[at], run.wait)
    before, after = mine[at - 1], mine[at]
    context = sent(before)
    # a ping does not read the helper's last message. so the request before the last one must have
    # sent the nine tenths that checks 1 and 2 ask for: in live runs it had sent 99 in 100.
    if at < 3 or 10 * sent(mine[at - 2]) < 9 * context:
        return 'the helper ran no short command between reading its file and the wait'
    grown = context - sent(mine[0])
    if grown < LINE_WORDS * run.lines:
        return 'the file is not in the context: that grew by %d tokens, and the file has %d words' % (
            grown, LINE_WORDS * run.lines)
    pings, no_log = pings_of(folder, helper) if run.plugin else ([], None)
    numbers.update(context=context, next_read=number(after['usage']['read']), no_log=no_log,
                   pings=[p for p in pings if before['start'] < p['at'] < after['start']],
                   helper_requests=len(mine), main_requests=len(steps) - len(mine))
    return None


def pings_of(folder, helper):
    """the helper's pings, from the plugin's log, and why they are not known. that is no problem of the
    run: whether the cache was kept shows in the helper's own request. a plugin that does not know
    the new version sends no ping, and can log nothing."""
    logs = glob.glob(glob.escape(str(folder)) + '/plugins/data/*/logs/*.jsonl')
    if not logs:
        return [], "the plugin's log was not found: it is in another place, or the plugin had nothing to log"
    try:
        return [ping_of(line) for log in logs for line in json_lines(log)
                if line['event'] == 'ping' and line['helper'] == helper], None
    except Exception as error:
        return [], "the plugin's log has a form that this script does not know (%s: %s)" % (type(error).__name__, error)


def ping_of(line):
    """a ping's time and counts, from its line in the log. a ping that failed has a reason, and no counts."""
    ping = {'at': number(line.get('requestAt', line.get('launchAt')))}
    if line.get('outcome') == 'failed':
        return dict(ping, failed=line.get('reason'))
    return dict(ping, read=number(line.get('read')), output=number(line.get('output')))


# -- the checks --

PASSED, FAILED, UNMEASURED = 'passed', 'failed', 'not measured'


def kept(run):
    """checks 1 and 2: each of two pings, and the request after the wait, read nine tenths."""
    if run['problem']:
        return UNMEASURED, run['problem']
    context, pings = run['context'], run['pings']
    shown = ['nothing (%s)' % p['failed'] if 'failed' in p else '%d' % p['read'] for p in pings]
    text = ('context %d tokens; %s; the next request read %d (needed: two pings, and at least 9/10 of the '
            'context read by each and by the next request)'
            % (context, run['no_log'] or '%d ping(s) in the wait%s'
               % (len(pings), ', which read ' + ', '.join(shown) if shown else ''), run['next_read']))
    good = [10 * read >= 9 * context for read in [run['next_read']] + [p.get('read', 0) for p in pings]]
    # the helper's own request first: when it lost the cache, the pings do not matter.
    if good[0] and run['no_log']:
        return UNMEASURED, text
    return PASSED if len(pings) >= 2 and all(good) else FAILED, text


def lost(run):
    """check 3: without the plugin, the same wait loses the cache."""
    if run['problem']:
        return UNMEASURED, run['problem']
    return PASSED if 2 * run['next_read'] < run['context'] else FAILED, (
        'context %d tokens; the next request read %d (less than half)' % (run['context'], run['next_read']))


def small_and_apart(runs):
    """check 4: a ping writes at most one token, and comes no sooner than 4 min 20 s after the one before."""
    outputs, gaps, short, unknown = [], [], [], []
    for run in runs:
        pings = run.get('pings', [])
        ran = [p['output'] for p in pings if 'output' in p]
        outputs += ran
        times = sorted(p['at'] for p in pings)
        gaps += [later - earlier for earlier, later in zip(times, times[1:])]
        if run.get('no_log'):
            unknown.append('%s: %s' % (run['run'].name, run['no_log']))
        elif len(ran) < 2:
            short.append(run['run'].name)
    text = 'output tokens %s; time between the pings of a wait: %s' % (
        ', '.join(map(str, outputs)) or 'none', ', '.join('%.1f s' % (g / 1000) for g in gaps) or 'none')
    if any(n > 1 for n in outputs) or any(g < MIN_PING_GAP_MS for g in gaps):
        return FAILED, text + ' (at most 1 token, at least 260 s)'
    if short:
        unknown.append('fewer than two pings ran in the wait of ' + ' and '.join(short))
    if unknown:
        return UNMEASURED, '; '.join([text] + unknown)
    return PASSED, text + ' (at most 1 token, at least 260 s)'


def pair_problem(pair):
    with_plugin, without = pair
    for run in pair:
        if run['problem']:
            return '%s: %s' % (run['run'].name, run['problem'])
    if with_plugin['no_log']:
        return '%s: %s' % (with_plugin['run'].name, with_plugin['no_log'])
    if not any('read' in p for p in with_plugin['pings']):
        return 'no ping ran in the wait of the run with the plugin'
    return None


def counts(pair):
    return [(run['helper_requests'], run['main_requests']) for run in pair]


def no_trace(pairs):
    """check 5: the same counts of requests with and without the plugin. the model can take another
    number of steps by itself, so a pair that differs is run once more before it is given up."""
    last = pairs[-1]
    problem = pair_problem(last)
    text = ', then '.join(
        'helper requests %d with and %d without the plugin, main requests %d and %d'
        % (a[0], b[0], a[1], b[1]) for a, b in (counts(p) for p in pairs if not pair_problem(p)))
    if problem:
        return UNMEASURED, problem + ('; before that ' + text if text else '')
    with_plugin, without = counts(last)
    return PASSED if with_plugin == without else UNMEASURED, text


# -- the whole --

def refuse(why):
    print('live-check: %s' % why, file=sys.stderr)
    sys.exit(2)


def stopped(sign, _frame):
    # never given back: a session that is being started is noted first, and no other starts.
    starting.acquire()
    for process in list(running):
        stop(process)
    os._exit(128 + sign)


def main(arguments):
    # a character that the output cannot show must not end the check.
    sys.stdout.reconfigure(errors='backslashreplace')
    if len(arguments) > 1:
        refuse('usage: live-check.sh [<claude binary>]')
    folder = os.environ.get('CLAUDE_CONFIG_DIR')
    if not folder:
        refuse('CLAUDE_CONFIG_DIR is not set. Name the configuration folder whose login the sessions use.')
    if not os.path.isdir(folder):
        refuse('CLAUDE_CONFIG_DIR is not a folder')
    name = arguments[0] if arguments else 'claude'
    binary = shutil.which(name)
    if binary is None:
        refuse('cannot find the claude binary: %s' % name)
    binary = os.path.abspath(binary)
    env = {key: os.environ[key] for key in KEPT if key in os.environ}
    # the path as the caller wrote it: claude code finds a login by it.
    env.update(CLAUDE_CONFIG_DIR=os.path.join(os.getcwd(), folder), DISABLE_AUTOUPDATER='1')
    work = pathlib.Path(tempfile.mkdtemp(prefix='agent-keepalive-live-check-')).resolve()
    # only the exit status: what it prints names the account.
    why = None
    try:
        status = subprocess.run([binary, 'auth', 'status'], env=env, cwd=work, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=LOGIN_TIMEOUT)
        if status.returncode != 0:
            why = 'the folder in CLAUDE_CONFIG_DIR has no login'
    except subprocess.TimeoutExpired:
        why = 'the login was not checked: "claude auth status" took over %d s' % LOGIN_TIMEOUT
    except OSError as error:
        why = 'cannot run %s: %s' % (binary, error.strerror)
    if why:
        shutil.rmtree(work)
        refuse(why)

    for sign in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(sign, stopped)
    version = json.loads((PLUGIN / '.claude-plugin' / 'plugin.json').read_text())['version']
    print('live check of agent-keepalive %s, with %s sessions and the login of CLAUDE_CONFIG_DIR.' % (version, MODEL))
    print('This costs at most 5 dollars in API prices: 5 sessions, or 7 when check 5 runs its pair again, '
          'each with a limit of its own.')
    print('It takes about 10 minutes. The files of the runs: %s' % work, flush=True)
    began = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        start = lambda run: pool.submit(session, binary, run, work, env)
        long = [start(run) for run in (EVERY, LIMITED_RUN, WITHOUT)]
        pairs = [[f.result() for f in [start(run) for run in PAIR]]]
        if not pair_problem(pairs[0]) and len(set(counts(pairs[0]))) > 1:
            again = [run._replace(name=run.name + '-2') for run in PAIR]
            pairs.append([f.result() for f in [start(run) for run in again]])
        every, limited, without = [f.result() for f in long]

    checks = [('every tool', kept(every)), ('limited tools', kept(limited)),
              ('without the plugin', lost(without)), ('the pings', small_and_apart((every, limited))),
              ('no trace of a ping', no_trace(pairs))]
    print()
    for place, (title, (verdict, text)) in enumerate(checks, 1):
        # what another program said can have more than one line.
        print('check %d (%s): %s: %s' % (place, title, verdict, ' '.join(text.split())))

    runs = [every, limited, without] + [run for pair in pairs for run in pair]
    starts = [run['start'] for run in runs if run['start']]
    costs = [run['cost'] for run in runs if run['cost'] is not None]
    print()
    print('Claude Code %s, %s, agent-keepalive %s; %.0f s; %s%.2f dollars in API prices, as Claude Code counts.' % (
        ' and '.join(sorted({str(s.get('claude_code_version')) for s in starts})) or 'unknown',
        ' and '.join(sorted({str(s.get('model')) for s in starts})) or MODEL,
        version, time.monotonic() - began,
        'at least ' if len(costs) < len(runs) else '', sum(costs)))
    return 0 if all(verdict == PASSED for _, (verdict, _) in checks) else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))

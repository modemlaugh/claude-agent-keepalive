#!/bin/sh
# tests bin/report-version.sh: when it opens an issue, and what is in it. a
# stand-in for gh keeps the issues in a file, so nothing reaches GitHub.
#
# needs: python3.
# run: bin/test-report-version.sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
exec python3 -I - "$here" <<'PY'
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(sys.argv[1]) / 'report-version.sh'
REPO = 'owner/name'
RUN = 'https://github.com/owner/name/actions/runs/1'
TITLE = 'Claude Code 2.1.400: checks fail'

# the stand-in. as gh does, it lists 30 open issues of any account, unless its
# flags say otherwise, and it refuses what the script has no reason to ask.
GH = r'''
import json, os, pathlib, sys
home = pathlib.Path(os.environ['STAND_IN'])
state = json.loads((home / 'state.json').read_text())
args = sys.argv[1:]
with open(home / 'calls', 'a') as f:
    f.write(json.dumps(args) + '\n')
what, flags = args[:2], args[2:]
flags = dict(zip(flags[::2], flags[1::2]))
if flags.pop('--repo') != 'owner/name':
    sys.exit('another repository')
if what == ['issue', 'list']:
    if state['list_fails']:
        sys.exit('HTTP 502')
    if (flags.pop('--json'), flags.pop('--jq')) != ('title', '.[].title'):
        sys.exit('another output')
    app = flags.pop('--app', None)
    which = flags.pop('--state', 'open')
    # github finds words, not a whole title.
    words = flags.pop('--search', '').replace('in:title', '').split()
    limit = int(flags.pop('--limit', 30))
    if flags:
        sys.exit('flags that the stand-in does not know: %s' % flags)
    found = [i['title'] for i in state['issues']
             if app in (None, i['app']) and which in ('all', i['state']) and all(w in i['title'] for w in words)]
    print('\n'.join(found[:limit]))
elif what == ['issue', 'create']:
    if state['create_fails']:
        sys.exit('HTTP 502')
    (home / 'created.json').write_text(json.dumps(flags))
    print('https://github.com/owner/name/issues/7')
else:
    sys.exit('a call that the stand-in does not know: %s' % args)
'''


def issue(title=TITLE, app='github-actions', state='open'):
    return {'title': title, 'app': app, 'state': state}


class Report(unittest.TestCase):
    def report(self, *arguments, issues=(), list_fails=False, create_fails=False, repo=REPO):
        with tempfile.TemporaryDirectory() as folder:
            home = pathlib.Path(folder)
            (home / 'state.json').write_text(json.dumps(
                {'issues': list(issues), 'list_fails': list_fails, 'create_fails': create_fails}))
            gh = home / 'gh'
            gh.write_text('#!%s -I\n%s' % (sys.executable, GH))
            gh.chmod(0o755)
            env = {'PATH': '%s:/usr/bin:/bin' % home, 'STAND_IN': str(home)}
            if repo is not None:
                env['GITHUB_REPOSITORY'] = repo
            done = subprocess.run([SCRIPT, *arguments], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, timeout=30)
            calls = home / 'calls'
            created = home / 'created.json'
            done.calls = calls.read_text().splitlines() if calls.exists() else []
            done.created = json.loads(created.read_text()) if created.exists() else None
            return done

    def opens(self, done):
        self.assertEqual((done.returncode, done.stderr), (0, ''))
        self.assertIsNotNone(done.created)
        return done.created

    def opens_none(self, done):
        self.assertEqual((done.returncode, done.stderr), (0, ''))
        self.assertIsNone(done.created)

    def refuses(self, done):
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertEqual(done.calls, [])
        self.assertIn('report-version: ', done.stderr)

    def test_a_first_failure_opens_an_issue(self):
        created = self.opens(self.report('2.1.400', RUN, 'plugin-tests', 'install-check'))
        self.assertEqual(set(created), {'--title', '--body'})
        self.assertEqual(created['--title'], TITLE)
        lines = created['--body'].splitlines()
        self.assertIn("- the plugin's tests (`claude plugin test agent-keepalive`)", lines)
        self.assertIn('- the install check (`bin/test-install.sh`)', lines)
        self.assertEqual(sum(line.startswith('- ') for line in lines), 2)
        self.assertIn(RUN, created['--body'])
        self.assertIn('start the workflow by hand with 2.1.400', created['--body'])

    def test_each_check_has_its_own_line(self):
        found = set()
        for name in ('start', 'plugin-validator', 'marketplace-validator', 'plugin-tests', 'install-check'):
            body = self.opens(self.report('2.1.400', RUN, name))['--body']
            items = [line for line in body.splitlines() if line.startswith('- ')]
            self.assertEqual(len(items), 1)
            found.update(items)
        self.assertEqual(len(found), 5)

    def test_an_open_issue_with_the_title_is_enough(self):
        self.opens_none(self.report('2.1.400', RUN, 'plugin-tests', issues=[issue()]))

    def test_a_closed_issue_with_the_title_is_enough(self):
        self.opens_none(self.report('2.1.400', RUN, 'plugin-tests', issues=[issue(state='closed')]))

    def test_an_issue_of_another_account_does_not_count(self):
        self.opens(self.report('2.1.400', RUN, 'plugin-tests', issues=[issue(app='someone')]))

    def test_only_the_whole_title_counts(self):
        near = ['Claude Code 2.1.4001: checks fail', 'Re: ' + TITLE, TITLE + ' again', 'Claude Code 2.1.40: checks fail']
        self.opens(self.report('2.1.400', RUN, 'plugin-tests', issues=[issue(title) for title in near]))

    def test_the_title_is_found_behind_many_others(self):
        many = [issue('%s (%d)' % (TITLE, n)) for n in range(60)]
        self.opens_none(self.report('2.1.400', RUN, 'plugin-tests', issues=[*many, issue()]))

    def test_a_failed_lookup_opens_none_and_fails(self):
        done = self.report('2.1.400', RUN, 'plugin-tests', list_fails=True)
        self.assertEqual(done.returncode, 1)
        self.assertIsNone(done.created)
        self.assertIn('HTTP 502', done.stderr)

    def test_an_issue_that_is_not_opened_fails(self):
        done = self.report('2.1.400', RUN, 'plugin-tests', create_fails=True)
        self.assertEqual(done.returncode, 1)
        self.assertIn('HTTP 502', done.stderr)

    def test_a_malformed_version_is_refused(self):
        for version in ('', 'latest', '2.1', '2.1.400.1', 'v2.1.400', '2.1.400-dev', '2.1.400\nx', 'x\n2.1.400', '$(id)'):
            with self.subTest(version):
                self.refuses(self.report(version, RUN, 'plugin-tests'))

    def test_an_unknown_check_is_refused(self):
        for names in (('other',), ('plugin-tests', 'other'), ('',), ('plugin-tests install-check',), ('@someone',)):
            with self.subTest(names):
                self.refuses(self.report('2.1.400', RUN, *names))

    def test_a_missing_argument_is_refused(self):
        for arguments in ((), ('2.1.400',), ('2.1.400', RUN), ('2.1.400', '', 'plugin-tests')):
            with self.subTest(arguments):
                self.refuses(self.report(*arguments))

    def test_no_repository_is_refused(self):
        for repo in (None, ''):
            with self.subTest(repo):
                self.refuses(self.report('2.1.400', RUN, 'plugin-tests', repo=repo))


unittest.main(argv=['test-report-version'])
PY

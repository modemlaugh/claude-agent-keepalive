#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
export CHECK_PRIVATE="${CHECK_PRIVATE:-$here/check-private.sh}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TEST_PRIVATE_TMP="$tmp"
python3 - <<'PY'
import os
import pathlib
import subprocess

root = pathlib.Path(os.environ['TEST_PRIVATE_TMP'])
check = os.environ['CHECK_PRIVATE']
at = chr(64)
os.environ.update(GIT_CONFIG_GLOBAL='/dev/null', GIT_CONFIG_NOSYSTEM='1',
                  GIT_AUTHOR_NAME='test', GIT_COMMITTER_NAME='test',
                  GIT_AUTHOR_EMAIL='test@example.invalid',
                  GIT_COMMITTER_EMAIL='test@example.invalid')
count = 0
passed = 0

def git(*args):
    return subprocess.check_output(['git', *args], stderr=subprocess.DEVNULL).decode().strip()

def repo():
    global count
    count += 1
    p = root / str(count)
    p.mkdir()
    os.chdir(p)
    git('init', '-q', '-b', 'main')
    git('config', 'commit.gpgsign', 'false')
    pathlib.Path('data').write_text('base\n')
    git('add', '.')
    git('commit', '-qm', 'base')

def commit(text='safe', name='data', message='change'):
    name = name.replace('{at}', at)
    message = message.replace('{at}', at)
    pathlib.Path(name).write_bytes(text.replace('{at}', at).encode())
    git('add', '.')
    git('commit', '-qm', message)

def expect(name, hit, *args):
    global passed
    result = subprocess.run([check, *args], capture_output=True, text=True)
    assert (result.returncode != 0) == hit, (name, result.returncode, result.stdout)
    if hit and name != 'bad commit':
        assert 'private-check:' in result.stdout + result.stderr, name
    passed += 1
    print('ok', name)

for name, text, hit in [
    ('mac', '/Users/' + 'madeup/', True), ('linux', '/home/' + 'madeup/', True),
    ('windows', 'C:' + chr(92) + 'Users' + chr(92) + 'madeup' + chr(92), True),
    ('folder', '-Users-' + 'madeup-work', True),
    ('mac at the end of a line', 'see /Users/' + 'madeup', True),
    ('linux in quotes', '"/home/' + 'madeup"', True),
    ('windows, escaped, in quotes', '"C:' + chr(92) * 2 + 'Users' + chr(92) * 2 + 'madeup"', True),
    ('folder at the end of a line', '-Users-' + 'madeup', True),
    ('path near miss', '/var/madeup/', False),
    ('a page called home', 'https://example.com/home/page', False),
    ('a name left open', '/Users/<name>/ and /home/<name>', False),
    ('the placeholders', '/Users/u/x /home/u /home/user2 C:' + chr(92) + 'Users' + chr(92) + 'jane', False),
    ('a longer name than a placeholder', '/home/' + 'user21', True),
    ('email', 'madeup{at}real.invalid', True),
    ('example', 'test@example.com', False),
    ('noreply', '123+test@users.noreply.github.com noreply@anthropic.com', False),
]:
    repo(); commit(text); expect(name, hit, 'HEAD')
repo(); commit(message='madeup{at}real.invalid'); expect('message', True, 'HEAD')
repo(); commit(name='madeup{at}real.invalid'); expect('filename', True, 'HEAD')
repo(); commit('x\0y', name='binary madeup{at}real.invalid'); expect('binary name', True, 'HEAD')
repo(); commit('safe', name='space\nand madeup{at}real.invalid'); expect('newline name', True, 'HEAD')
repo(); commit('madeup{at}real.invalid'); commit('safe'); expect('removed line', False, 'HEAD')
repo(); commit('madeup{at}real.invalid\n'); commit('madeup{at}real.invalid\nmore\n'); expect('a line that was there before', False, 'HEAD')
repo(); git('mv', 'data', 'madeup' + at + 'real.invalid'); git('commit', '-qam', 'rename'); expect('rename', True, 'HEAD')
repo(); git('checkout', '-qb', 'side'); commit(name='side'); git('checkout', '-q', 'main'); commit(name='main'); git('merge', '--no-ff', '--no-commit', 'side'); commit('madeup{at}real.invalid'); expect('merge', True, 'HEAD')
for name, value, text, hit in [
    ('private name', 'hidden-word\n', 'HIDDEN-WORD', True),
    ('word boundary', 'hidden-word\n', 'hidden-words', False),
    ('empty list', '', 'safe', True),
]:
    repo(); pathlib.Path('.git/info/private-names').write_text(value); commit(text); expect(name, hit, 'HEAD')
repo(); pathlib.Path('.git/info/private-names').mkdir(); expect('unreadable list', True, 'HEAD')
repo(); expect('bad commit', True, 'not-a-commit')
for name, variable, value, hit in [
    ('the address of the author', 'GIT_AUTHOR_EMAIL', 'madeup{at}real.invalid', True),
    ('the address of the committer', 'GIT_COMMITTER_EMAIL', 'madeup{at}real.invalid', True),
    ('a merge on github', 'GIT_COMMITTER_EMAIL', 'noreply{at}github.com', False),
]:
    repo(); before = os.environ[variable]; os.environ[variable] = value.replace('{at}', at)
    commit(); os.environ[variable] = before; expect(name, hit, 'HEAD')
repo(); commit(message='bump\n\nSigned-off-by: dependabot[bot] <support{at}github.com>'); expect('a sign-off of dependabot', False, 'HEAD')
print(f'test-check-private: {passed} passed')
PY

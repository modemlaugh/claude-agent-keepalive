#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
export CHECK_PRIVATE="${CHECK_PRIVATE:-$here/check-private.sh}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TEST_PRIVATE_TMP="$tmp"
python3 - <<'PY'
import gzip
import os
import pathlib
import random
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

# the cases below record a failure and go on, so that one run shows them all.
failed = []
slash = chr(92)
users, home = '/' + 'Users/', '/' + 'home/'
mail = 'madeup' + at + 'real.invalid'
known = 'noreply' + at + 'anthropic.com'

def save(data, name='data', message='change'):
    path = pathlib.Path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data.encode() if isinstance(data, str) else data)
    git('add', '.')
    git('commit', '-qm', message)

# unlike expect, this asks for the exit status itself: a crash is no finding.
def want(name, status, *args, has=(), lacks=(), cwd=None, seconds=60, env=None, stdin=None):
    global passed
    try:
        r = subprocess.run([check, *args], capture_output=True, text=True,
                           cwd=cwd, timeout=seconds, env=env, input=stdin)
    except subprocess.TimeoutExpired:
        failed.append(name)
        print('FAIL', name, f'(over {seconds} s)')
        return
    out = r.stdout + r.stderr
    if (r.returncode != status or any(s not in out for s in has)
            or any(s in out for s in lacks)):
        failed.append(name)
        print('FAIL', name, 'exit', r.returncode, out[:400])
        return
    passed += 1
    print('ok', name)

def one(name, status, data, **options):
    repo(); save(data); want(name, status, 'HEAD', **options)

# files that are not plain utf-8 text
one('text with a nul byte', 1, 'a\0b\n' + mail + '\n')
one('a nul byte inside an address', 1, 'made\0up' + at + 'real.invalid\n')
one('utf-16 little endian', 1, (users + 'madeup/x\n').encode('utf-16-le'))
one('utf-16 big endian', 1, (users + 'madeup/x\n').encode('utf-16-be'))
one('utf-16 with a byte order mark', 1, (mail + '\n').encode('utf-16'))
for coding in ('utf-16-le', 'utf-16'):
    repo(); pathlib.Path('.git/info/private-names').write_text('mad\u00e9up\n', encoding='utf-8')
    save('for mad\u00e9up\n'.encode(coding)); want('a listed name in ' + coding, 1, 'HEAD')
repo(); save((mail + '\n').encode('utf-16')); save((mail + '\nmore\n').encode('utf-16'))
want('utf-16, a line that was there before', 0, 'HEAD')
rng = random.Random(1)
noise = bytes(rng.getrandbits(8) for _ in range(30000))
one('a binary file is named, not refused', 0, noise, has=['1 file(s)', 'by name only'])
one('an archive is named, not refused', 0, gzip.compress(noise), has=['1 file(s)', 'by name only'])
one('no line on binary files without one', 0, 'safe\n', lacks=['by name only'])
repo(); save('a\0b\n' + mail + '\n'); want('tree: text with a nul byte', 1, '--tree')
repo(); save(noise); want('tree: a binary file', 0, '--tree', has=['by name only'])

# the time grows with the input, not with its square. the limit of 60 s leaves
# room for a loaded machine: a quadratic step takes minutes on these inputs.
long = 'aB3+-' * 200000
one('a line of 1 MB', 0, long + '\n', seconds=60)
one('an address after 1 MB on one line', 1, long + ' ' + mail + '\n', seconds=60)
one('an address after 1 MB of its own letters', 1, 'a' * 1000000 + at + 'real.invalid\n', seconds=60)
equal = ['{"ok": true}'] * 50000
repo(); save('\n'.join(equal) + '\n'); equal[1] = 'changed'; save('\n'.join(equal) + '\n')
want('50000 equal lines, one changed', 0, 'HEAD', seconds=60)
equal[40000] = mail; save('\n'.join(equal) + '\n')
want('50000 equal lines, one address added', 1, 'HEAD', seconds=60, has=['"data":40001 email'])

# the added lines do not depend on the settings of git
repo(); save('a\nb\n', 'src/keep')
for key, value in [('color.ui', 'always'), ('diff.interHunkContext', '9'), ('diff.relative', 'true')]:
    git('config', key, value)
save('base\n' + mail + '\n')
want('an added line, whatever the diff settings', 1, 'HEAD', cwd='src', has=['"data":2 email'])
save('base\n' + mail + '\nmore\n')
want('an old line, whatever the diff settings', 0, 'HEAD', cwd='src',
     env=dict(os.environ, GIT_DIFF_OPTS='--unified=5'))
repo(); save('a\n\n\n\nb\nc\nd\n')
for key, value in [('diff.interHunkContext', '9'), ('diff.suppressBlankEmpty', 'true')]:
    git('config', key, value)
save('A\n\n\n\nb\nc\n' + mail + '\n')
want('an added line after blank lines of context', 1, 'HEAD', has=['"data":7 email'])
repo(); save('a\nb\nc\nd\ne\n'); git('checkout', '-qb', 'side'); save(mail + '\nb\nc\nd\ne\n')
git('checkout', '-q', 'main'); save('a\nb\nc\nd\nE\n'); git('merge', '-q', '--no-ff', '-m', 'merge', 'side')
want('a merge takes a line of one side', 0, 'HEAD')

# punctuation round an address
for name, value in [('backticks', '`' + known + '`'), ('after =', 'email=' + known),
                    ('emphasis', '*' + known + '*'), ('underscores', '_' + known + '_'),
                    ('braces', '{' + known + '}'),
                    ('a file mention', '`' + at + 'README.md`'),
                    ('a file mention in bold', '**' + at + 'CLAUDE.md**')]:
    one('no address: ' + name, 0, value + '\n')
one('an address in backticks', 1, '`' + mail + '`\n')
one('an address after =', 1, 'email=' + mail + '\n')

# text that only looks like a home folder or an address
for name, value in [('--home-dir', 'tool --home-dir DIR'), ('--users-file', 'tool --users-file x'),
                    ('--home-bg', ':root { --home-bg: #fff; }'),
                    ('./home', 'import x from ".' + home + 'index"'),
                    ('var(--home-bg)', 'color: var(--home-bg)'),
                    ('a word with home or users in it', 'smart-home-app power-users-only nav--users-list'),
                    ('a lower-case route', 'fetch("/' + 'users/profile")'),
                    ('an ssh clone url', 'git clone git' + at + 'github.com:owner/repo.git'),
                    ('a retina image', '<img src="logo' + at + '2x.png">')]:
    one('harmless: ' + name, 0, value + '\n')

# home folders, however the path to them begins
for name, value in [('wsl', '/mnt/c' + users), ('git bash', '/c' + users),
                    ('the macos data volume', '/System/Volumes/Data' + users),
                    ('an editor link', 'vscode://file' + users),
                    ('a unc path', slash * 2 + 'server' + slash + 'Users' + slash),
                    ('a unc path, escaped', slash * 4 + 'server' + slash * 2 + 'Users' + slash * 2),
                    ('windows in lower case', 'c:' + slash + 'users' + slash),
                    ('the windows folder form', 'C-' + '-Users-'),
                    ('the windows folder form in lower case', 'c-' + '-users-'),
                    ('the windows folder form of a long path', '----C-' + '-Users-'),
                    ('the folder form of wsl', '-mnt-c-' + 'Users-'),
                    ('the folder form of the macos data volume', '-System-Volumes-Data-' + 'Users-'),
                    ('the folder form inside another, macos', '-private-tmp-claude-501-' + '-Users-'),
                    ('the folder form inside another, linux', '-tmp-claude-1000-' + '-home-'),
                    ('a relative path', '../../..' + home),
                    ('a relative path, one folder up', '..' + home),
                    ('an editor link, linux', 'vscode://file' + home),
                    ('a drive behind a share', slash * 2 + 'server' + slash + 'c$' + slash + 'Users' + slash),
                    ('a linux home behind a share', slash * 2 + 'wsl$' + slash + 'Ubuntu' + slash + 'home' + slash),
                    ('after an ellipsis', '...' + home)]:
    one('home path: ' + name, 1, 'p=' + value + 'madeup\n')

# letters outside ascii
one('a home name that begins outside ascii', 1, users + '\u00c9lodie/x\n')
one('a home name in decomposed letters', 1, users + 'u\u0308lrich/x\n')
one('a local part that ends outside ascii', 1, 'jos\u00e9' + at + 'real.invalid\n')
one('a domain outside ascii', 1, 'madeup' + at + 'b\u00fccher.invalid\n')

# the place never shows the rest of a name
for name, file, part in [
        ('the folder form', 'logs/-' + 'Users-madeup-surname-proj/a', 'surname'),
        ('a space', 'x=' + users + 'madeup surname/a', 'surname'),
        ('letters outside ascii', 'x=' + home + 'jos\u00e9surname/a', 'surname'),
        ('an apostrophe', "o'brien" + at + 'real.invalid/a', "o'bri")]:
    repo(); save('x ' + mail + '\n', file)
    want('the place, ' + name, 1, 'HEAD', lacks=[part], has=['/a":1 email'])
repo(); pathlib.Path('.git/info/private-names').write_text('madeupsurname\nzelda madeupsurname\n')
save('x\n', 'notes of zelda madeupsurname')
want('the place, a listed name inside another', 1, 'HEAD', lacks=['zelda', 'madeupsurname'],
     has=['"notes of <private-name>":0 private-name'])
repo(); pathlib.Path('.git/info/private-names').write_text('madeupclient\n')
save('x\n', 'x=' + home + 'madeupclient/a')
want('the place, a listed home name', 1, 'HEAD', lacks=['madeupclient', '/ho...'],
     has=['<private-name>/a'])

# what the output says
one('no list is said', 0, 'safe\n', has=['no private name list'])
want('no list in ci is said', 0, '--ci', 'HEAD', has=['CI has no private name list'])
one('of an address, three letters', 1, mail + '\n', has=['"data":1 email "mad"\n'], lacks=['made'])
one('of a path, three letters', 1, home + 'madeup/x\n', has=['"data":1 path "/ho"\n'], lacks=['/hom', 'made'])
repo(); save('x\n', mail)
want('of an address in a file name, three letters', 1, 'HEAD', has=['"mad...":0 email "mad"\n'], lacks=['made'])
repo(); save('safe\n', message='change\n\nby ' + mail)
want('of an address in a message, three letters', 1, 'HEAD', has=['"<message>":3 email "mad"\n'], lacks=['made'])
repo(); pathlib.Path('.git/info/private-names').write_text('another\nmadeupclient\n')
save('for madeupclient\n')
want('of a listed name, the line of the list', 1, 'HEAD',
     has=['"data":1 private-name "list line 2"\n'], lacks=['made', 'no private name list'])
repo(); pathlib.Path('.git/info/private-names').write_text('jane\n'); save(home + 'jane/x\n')
want('a listed name has no exception, though it is a placeholder', 1, 'HEAD', has=['private-name'])
repo(); pathlib.Path('.git/info/private-names').write_text(known + '\n'); save('by ' + known + '\n')
want('a listed name has no exception, though its address has one', 1, 'HEAD', has=['private-name'])

# each commit it is given, and the finding names its own
repo(); save('x ' + mail + '\n'); older = git('rev-parse', 'HEAD')
save('x\n'); newer = git('rev-parse', 'HEAD')
place = f'private-check: {older} "data":1 email'
want('two commits, the second has the finding', 1, newer, older, has=[place])
want('two commits, the first has the finding', 1, older, newer, has=[place])
want('two commits on stdin, the second has the finding', 1, stdin=f'{newer}\n{older}\n', has=[place])
want('two commits on stdin, the first has the finding', 1, stdin=f'{older}\n{newer}\n', has=[place])

# the list and the folder
repo(); pathlib.Path('.git/info/private-names').write_bytes(b'\xef\xbb\xbfmadeupclient\n')
save('for madeupclient\n'); want('a list with a byte order mark', 1, 'HEAD')
repo(); save('x\n', 'src/keep'); save(mail + '\n', 'top')
want('a commit, from a subfolder', 1, 'HEAD', cwd='src')
want('the tree, from a subfolder', 1, '--tree', cwd='src')
repo(); save('x\n', 'src/keep'); pathlib.Path('.git/info/private-names').write_text('madeupclient\n')
save('for madeupclient\n', 'top')
want('the name list, from a subfolder', 1, 'HEAD', cwd='src')

# annotated tags
def tag(name, message, target='HEAD', tagger=None):
    before = os.environ['GIT_COMMITTER_EMAIL']
    os.environ['GIT_COMMITTER_EMAIL'] = tagger or before
    git('tag', '-a', '-m', message, name, target)
    os.environ['GIT_COMMITTER_EMAIL'] = before

repo(); tag('v1', 'release by ' + mail)
want('the message of a tag', 1, 'v1^{tag}', has=['"<message>":1 email'])
want('the message of a tag, by its name', 1, 'v1')
repo(); tag('v1', 'release', tagger=mail)
want('the address of the tagger', 1, 'v1^{tag}', has=['"<tagger>":0 email'])
repo(); tag('v1', 'release by ' + mail); tag('v2', 'again', target='v1')
want('a tag of a tag', 1, 'v2^{tag}')
repo(); save(mail + '\n'); tag('v1', 'release')
want('a tag alone does not read its commit', 0, 'v1^{tag}')
want('a tag by its name reads its commit', 1, 'v1')

print(f'test-check-private: {passed} passed, {len(failed)} failed')
assert not failed
PY

#!/usr/bin/env python3
"""Check what a push would publish: messages, addresses, added lines, file names."""
import difflib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

# a home folder with a name in it: unix, windows (with its backslashes escaped
# or not), and the form that claude code gives to a project's folder. the
# patterns are cut in two here so that they do not find themselves.
PATH = re.compile(r'(?<![a-z0-9])/(?:' + r'Users|home)/([a-z0-9._-]+)'
                  r'|\b[a-z]:(?:\\+|/)' + r'Users(?:\\+|/)([a-z0-9._-]+)'
                  r'|(?<![a-z0-9])-' + r'(?:Users|home)-([a-z0-9._]+)', re.I)
EMAIL = re.compile(r'[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}')

# the made-up names of home folders in this repository's tests.
PLACEHOLDERS = {
    'u': 'the home folder of the tests',
    'user2': 'a second one, whose name begins like the first',
    'jane': 'the home folder of the tests on windows',
}
# addresses that belong to nobody. the reserved example domains and github's
# noreply domain are let through below.
ADDRESSES = {
    'noreply@anthropic.com': "claude's line under a commit",
    'noreply@github.com': 'the committer of a merge on github',
    'support@github.com': "dependabot's sign-off",
    'test@test-project-123456.iam.gserviceaccount.com': "the service account of the secret scan's tests",
}


def git(*args):
    result = subprocess.run(['git', *args], stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL)
    if result.returncode:
        raise ValueError('cannot read git data')
    return result.stdout


def decode(value):
    return value.decode('utf-8', 'surrogateescape')


def main():
    args = sys.argv[1:]
    tree = args == ['--tree']
    ci = '--ci' in args
    args = [a for a in args if a != '--ci']
    names = []
    common = Path(decode(git('rev-parse', '--git-common-dir')).strip())
    private = common / 'info/private-names'
    if ci:
        print('private-check: CI has no private name list.')
    elif os.path.lexists(private):
        if not private.is_file() or private.stat().st_mode & 0o444 == 0:
            raise ValueError('private name list is unreadable')
        lines = private.read_text().splitlines()
        names = [(n, re.compile(r'(?<!\w)' + re.escape(s.strip()) + r'(?!\w)', re.I))
                 for n, s in enumerate(lines, 1) if s.strip()]
        if not names:
            raise ValueError('private name list is empty')
    else:
        print('private-check: no private name list; checking paths and emails.')
    found = 0

    def scan(commit, file, line, text):
        nonlocal found
        hits = []
        for match in PATH.finditer(text):
            if next(filter(None, match.groups())).lower() not in PLACEHOLDERS:
                hits.append(('path', match[0][:3]))
        for match in EMAIL.finditer(text):
            domain = match[0].rsplit('@', 1)[1].lower()
            if (match[0].lower() in ADDRESSES
                    or domain in ('noreply.github.com', 'users.noreply.github.com')
                    or any(domain == d or domain.endswith('.' + d)
                           for d in ('example.com', 'example.net', 'example.org',
                                     'example.invalid', 'example.test', 'example'))):
                continue
            hits.append(('email', match[0][:3]))
        for number, pattern in names:
            if pattern.search(text):
                hits.append(('private-name', 'list line ' + str(number)))
        # redact the location too: a file name can itself contain a finding.
        location = file
        for pattern in [PATH, EMAIL]:
            location = pattern.sub(lambda m: m[0][:3] + '...', location)
        for _, pattern in names:
            location = pattern.sub('<private-name>', location)
        for rule, shown in hits:
            print(f'private-check: {commit} {json.dumps(location)}:{line} {rule} {json.dumps(shown)}')
            found += 1

    def entries(rev):
        result = {}
        for entry in git('ls-tree', '-rz', rev).split(b'\0'):
            if entry:
                meta, name = entry.split(b'\t', 1)
                mode, kind, oid = meta.split()
                if kind == b'blob':
                    result[name] = oid
        return result

    if tree:
        for name in git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split(b'\0'):
            if not name:
                continue
            file = decode(name)
            scan('TREE', file, 0, file)
            path = Path(file)
            content = os.readlink(path).encode() if path.is_symlink() else path.read_bytes()
            for n, line in enumerate(decode(content).splitlines(), 1):
                scan('TREE', file, n, line)
    else:
        commits = args or sys.stdin.read().split()
        for rev in commits:
            commit = decode(git('rev-parse', '--verify', rev + '^{commit}')).strip()
            for n, line in enumerate(decode(git('show', '-s', '--format=%B', commit)).splitlines(), 1):
                scan(commit, '<message>', n, line)
            for who, field in (('<author>', '%ae'), ('<committer>', '%ce')):
                scan(commit, who, 0, decode(git('show', '-s', '--format=' + field, commit)).strip())
            parents = decode(git('show', '-s', '--format=%P', commit)).split()
            olds = [entries(p) for p in parents] or [{}]
            for name, blob in entries(commit).items():
                if all(old.get(name) == blob for old in olds):
                    continue
                file = decode(name)
                scan(commit, file, 0, file)
                content = git('cat-file', 'blob', decode(blob))
                if b'\0' in content:
                    continue
                lines = decode(content).splitlines()
                added = set(range(len(lines)))
                for old in olds:
                    before = decode(git('cat-file', 'blob', decode(old[name]))).splitlines() if name in old else []
                    indexes = set()
                    for op, _, _, start, end in difflib.SequenceMatcher(None, before, lines, autojunk=False).get_opcodes():
                        if op in ('insert', 'replace'):
                            indexes.update(range(start, end))
                    added &= indexes
                for n in sorted(added):
                    scan(commit, file, n + 1, lines[n])
    print(f'private-check: {found} finding(s).')
    return bool(found)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, UnicodeError):
        print('private-check: cannot read commit, tree or private name list; refused.', file=sys.stderr)
        sys.exit(2)

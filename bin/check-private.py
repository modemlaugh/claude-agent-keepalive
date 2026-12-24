#!/usr/bin/env python3
"""Check what a push would publish: messages, addresses, added lines, file names."""
from collections import Counter
import json
import os
from pathlib import Path
import re
import subprocess
import sys

# a home folder with a name in it. the patterns are cut in two here so that
# they do not find themselves. a name holds letters of any script, and the
# accents of a letter that is written in two parts.
LETTER = r'\w\u0300-\u036f'
NAME = '([' + LETTER + '.-]+)'
PATH = re.compile(
    # macos, also as wsl, git bash or an editor link write it. its capital
    # tells it from a web route.
    r'/' + r'Users/' + NAME
    # linux. not after a letter or a digit, as in a url, unless it is an
    # editor link, and not in ./
    + r'|(?:(?<![A-Za-z0-9])(?<!(?<!\.)\.)|(?<=://file))/' + r'home/' + NAME
    # windows: with a drive, or with backslashes, which may be escaped.
    + r'|\b(?i:[a-z]:(?:\\+|/)' + r'Users(?:\\+|/))' + NAME
    + r'|(?i:\\(?:Users|home)\\+)' + NAME
    # the form that claude code gives to a project's folder, which has a "-"
    # for each separator. a long option begins with "--home" or "--users" too:
    # so "home" needs a letter or a digit before its two "-", and "users" in
    # lower case needs the letter of a drive.
    + r'|(?:-Users|(?<![A-Za-z0-9])[A-Za-z]--(?i:users)'
    + r'|(?:(?<![A-Za-z0-9-])|(?<=[A-Za-z0-9]-))-home)-([' + LETTER + '._]+)')
# the part before the "@" is bounded, so that a long line stays quick. it
# leaves out the punctuation that markdown and code put round an address.
EMAIL = re.compile('[' + LETTER + r'.%+-]{1,64}@[^\W_]+'
                   r'(?:[.\u0300-\u036f-]+[^\W_]+)*\.[^\W\d_]{2,}')
# an image for a dense screen is named like an address: a name, "@", "2x.png".
RETINA = re.compile(r'[1-9]x\.(?:png|jpe?g|gif|webp|svg)', re.I)
# bytes that text does not hold: control codes, and bytes that are not utf-8.
NOT_TEXT = re.compile(r'[\x01-\x08\x0e-\x1a\x1c-\x1f\x7f\udc80-\udcff]')
SEPARATOR = re.compile(r'[/\\]')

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
    'git@github.com': "the user in github's ssh clone addresses",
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


def blob(oid):
    return git('cat-file', 'blob', decode(oid))


def codings(content):
    """the ways to read a file as text: none for one that is not text."""
    if content.startswith((b'\xff\xfe', b'\xfe\xff')):
        return ['utf-16']
    if b'\0' not in content:
        return ['utf-8']
    even, odd = content[0::2].count(0), content[1::2].count(0)
    # utf-16 without a mark has the zero bytes of its latin letters on one side.
    if max(even, odd) <= max(4 * min(even, odd), len(content) // 20):
        rest = decode(content.replace(b'\0', b''))
        if (len(rest) - len(NOT_TEXT.sub('', rest))) * 10 > len(rest):
            return []
    # read both ways, so that a wrong guess hides nothing.
    return ['utf-8', 'utf-16-le' if odd >= even else 'utf-16-be']


def split(content, coding):
    errors = 'surrogateescape' if coding == 'utf-8' else 'replace'
    # git ends a line at "\n" only, so the numbers agree with its diff.
    return content.decode(coding, errors).split('\n')


def diff_adds(old, new):
    """the numbers of the lines that git's diff adds from one blob to another."""
    added, number = set(), 0
    # the flags undo settings that would change the diff, or empty it.
    diff = git('diff', '--no-relative', '--no-color', '--no-ext-diff',
               '--no-textconv', '--text', '-U0', decode(old), decode(new))
    for line in diff.split(b'\n'):
        if line.startswith(b'@@'):
            number = int(re.match(rb'@@ -\S+ \+(\d+)', line)[1])
        elif number and line.startswith(b'+'):
            added.add(number)
            number += 1
        elif number and line[:1] in (b' ', b''):
            # context, which a setting can add despite -U0. another setting
            # takes the space off a blank line.
            number += 1
    return added


def added_lines(new, content, olds, coding):
    """the numbered lines of blob new, held in content, that no parent has."""
    lines = split(content, coding)
    added = set(range(1, len(lines) + 1))
    if coding == 'utf-8':
        for old in olds:
            added &= diff_adds(old, new)
    else:
        # git's diff reads bytes: compare the decoded lines themselves.
        before = {line for old in olds for line in split(blob(old), coding)}
        added = {n for n in added if lines[n - 1] not in before}
    return [(n, lines[n - 1]) for n in sorted(added)]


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
        # some editors put a byte order mark before the first name.
        lines = private.read_text(encoding='utf-8-sig').splitlines()
        names = [(n, re.compile(r'(?<!\w)' + re.escape(s.strip()) + r'(?!\w)', re.I))
                 for n, s in enumerate(lines, 1) if s.strip()]
        if not names:
            raise ValueError('private name list is empty')
    else:
        print('private-check: no private name list; checking paths and emails.')
    found = 0
    unread = set()

    def matches(text):
        for match in PATH.finditer(text):
            if next(filter(None, match.groups())).lower() not in PLACEHOLDERS:
                yield 'path', match[0][:3]
        for match in EMAIL.finditer(text):
            address = match[0].lstrip('._%+-').lower()
            domain = address.rsplit('@', 1)[1]
            if (address in ADDRESSES
                    or RETINA.fullmatch(domain)
                    or domain in ('noreply.github.com', 'users.noreply.github.com')
                    or any(domain == d or domain.endswith('.' + d)
                           for d in ('example.com', 'example.net', 'example.org',
                                     'example.invalid', 'example.test', 'example'))):
                continue
            yield 'email', match[0][:3]
        for number, pattern in names:
            if pattern.search(text):
                yield 'private-name', 'list line ' + str(number)

    def redact(file):
        """the place to show: a finding is cut out, with the rest of its name."""
        spans = []
        for pattern in (PATH, EMAIL):
            for match in pattern.finditer(file):
                start = match.start()
                if file[start] not in '/\\':
                    start = max(file.rfind('/', 0, start), file.rfind('\\', 0, start)) + 1
                end = SEPARATOR.search(file, match.end())
                spans.append((start, end.start() if end else len(file), False))
        for _, pattern in names:
            spans += [(m.start(), m.end(), True) for m in pattern.finditer(file)]
        merged = []
        for start, end, private in sorted(spans):
            if merged and start < merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], end)
                merged[-1][2] |= private
            else:
                merged.append([start, end, private])
        shown, done = '', 0
        for start, end, private in merged:
            # no letter of a listed name, and at most three of another finding.
            shown += file[done:start] + ('<private-name>' if private else file[start:start + 3] + '...')
            done = end
        return shown + file[done:]

    def scan(commit, file, *readings):
        """report the findings in the numbered lines of each reading of a file."""
        nonlocal found
        hits = Counter()
        for reading in readings:
            here = Counter()
            for line, text in reading:
                seen = Counter(matches(text))
                if '\0' in text:
                    # a zero byte can cut a word in two: read it without too.
                    seen |= Counter(matches(text.replace('\0', '')))
                for (rule, shown), count in seen.items():
                    here[line, rule, shown] += count
            hits |= here  # two readings that agree report a finding once
        if hits:
            # redact the location too: a file name can itself contain a finding.
            location = redact(file)
            for line, rule, shown in hits.elements():
                print(f'private-check: {commit} {json.dumps(location)}:{line} {rule} {json.dumps(shown)}')
                found += 1

    def entries(rev):
        result = {}
        for entry in git('ls-tree', '-rz', '--full-tree', rev).split(b'\0'):
            if entry:
                meta, name = entry.split(b'\t', 1)
                mode, kind, oid = meta.split()
                if kind == b'blob':
                    result[name] = oid
        return result

    def message(commit, text):
        scan(commit, '<message>', enumerate(text.splitlines(), 1))

    if tree:
        os.chdir(decode(git('rev-parse', '--show-toplevel')).rstrip('\n'))
        for name in git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split(b'\0'):
            if not name:
                continue
            file = decode(name)
            scan('TREE', file, [(0, file)])
            path = Path(file)
            content = os.readlink(path).encode() if path.is_symlink() else path.read_bytes()
            ways = codings(content)
            if not ways:
                unread.add(file)
            scan('TREE', file, *(enumerate(split(content, way), 1) for way in ways))
    else:
        for rev in args or sys.stdin.read().split():
            oid = decode(git('rev-parse', '--verify', rev)).strip()
            # an annotated tag publishes its own message and its tagger.
            while git('cat-file', '-t', oid) == b'tag\n':
                head, _, text = decode(git('cat-file', 'tag', oid)).partition('\n\n')
                header = dict(line.split(' ', 1) for line in head.split('\n') if ' ' in line)
                message(oid, text)
                for address in re.findall(r'<([^<>]*)>', header.get('tagger', '')):
                    scan(oid, '<tagger>', [(0, address)])
                oid = header['object']
            # "x^{tag}" is git's name for the tag alone. the hook uses it, so
            # that a new tag does not read a commit that is already published.
            if rev.endswith('^{tag}'):
                continue
            commit = decode(git('rev-parse', '--verify', oid + '^{commit}')).strip()
            message(commit, decode(git('show', '-s', '--format=%B', commit)))
            for who, field in (('<author>', '%ae'), ('<committer>', '%ce')):
                scan(commit, who, [(0, decode(git('show', '-s', '--format=' + field, commit)).strip())])
            parents = decode(git('show', '-s', '--format=%P', commit)).split()
            olds = [entries(p) for p in parents] or [{}]
            for name, new in entries(commit).items():
                if all(old.get(name) == new for old in olds):
                    continue
                file = decode(name)
                scan(commit, file, [(0, file)])
                content = blob(new)
                ways = codings(content)
                if not ways:
                    unread.add(file)
                before = [old[name] for old in olds if name in old]
                scan(commit, file, *(added_lines(new, content, before, way) for way in ways))
    if unread:
        print(f'private-check: {len(unread)} file(s) that are not text, checked by name only.')
    print(f'private-check: {found} finding(s).')
    return bool(found)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, UnicodeError):
        print('private-check: cannot read commit, tree or private name list; refused.', file=sys.stderr)
        sys.exit(2)

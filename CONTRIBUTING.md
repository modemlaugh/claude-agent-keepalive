# Contributing

## Tests come first

A new feature needs tests, and the tests are written first: see each one
fail before you write the code that makes it pass. A fix for a bug starts
with a test that shows the bug.

## Set up

```sh
npm ci
git config core.hooksPath .githooks
```

The hooks in `.githooks/` need the
[pre-commit framework](https://pre-commit.com) and
[TruffleHog](https://github.com/trufflesecurity/trufflehog) on your machine.
The pre-commit framework fetches and builds its other tools (shellcheck,
actionlint, zizmor and a pinned TruffleHog) the first time it runs. The commit
hook runs the pre-commit hooks on the staged files. The push hook scans every
commit about to be pushed with TruffleHog (its message, and the whole of each
file it adds or changes, text or binary), then type-checks each pushed tip
as committed; it refuses the push on a finding or a type error. A commit that removes a
secret, or changes other lines of a file that already holds one, is not
refused.

Before that scan, the push hook looks for private matter in what the push would
publish: the messages, the authors' and committers' addresses, the added lines
and the file names of the new commits, and the message and the tagger's address
of an annotated tag. It refuses personal paths, email addresses, and the names
in your own list, one name on each line of
`$(git rev-parse --git-common-dir)/info/private-names`. The list stays on your
machine: without one the hook says so and checks no names, and an empty or
unreadable one refuses the push. CI checks paths and addresses in commits, not
in tags. The check needs Python 3, and it finds patterns only: still read what
you push.

The check reads UTF-16 and text that holds zero bytes. A file that is not text,
such as an image or an archive with zero bytes in it, is checked by its name
only, and the output says how many such files there were.

The check's exceptions, each with its reason, are in `bin/check-private.py`. It
cannot tell a web route of the form `/home/<word>`, or a word such as
`nav--home-<word>`, from a home folder. To let such a text pass, add a line with
its reason there: the folder's name to `PLACEHOLDERS`, or an address to
`ADDRESSES`. A folder's name then passes in every path. A name on your list has
no exception.

## Run the checks

```sh
npm test                      # the plugin's tests (claude plugin test)
npm run validate              # the plugin validator
bin/typecheck.sh              # the type check
pre-commit run --all-files    # all the pre-commit hooks, on every file
bin/test-typecheck.sh         # declaration and committed-tip regression tests
bin/test-check-private.sh     # the private pattern tests
bin/test-pre-push.sh          # the push hook's tests (needs TruffleHog)
```

`bin/typecheck.sh` checks the plugin's hooks, declaration files and tests.
It needs the engine's type declarations, which exist only
where Claude Code has loaded its plugin-authoring skill in a logged-in
session, so CI cannot run it. Run it before each push (the push hook does).
Set `CLAUDE_CODE_TYPES` to the path of `claude-code.d.ts` to use another copy.

CI runs the pre-commit hooks, the plugin and marketplace validators and the
tests on every pull request, and TruffleHog on every push and pull request.

## Branches

Development is trunk-based.

- `main` is the trunk. It stays releasable.
- Work on a short-lived branch named `feature/...`, `fix/...` or `chore/...`.
  One branch, one pull request.
- Keep the branch up to date with `main`. Pull requests are squash-merged.
- `stable` is protected. It only fast-forwards to a release tag, and installs
  follow it. Release notes go in each GitHub Release.

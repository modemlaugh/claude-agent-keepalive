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
`nav--home-<word>` or `Power-Users-<word>`, from a home folder. To let such a
text pass, add a line with its reason there: the folder's name to
`PLACEHOLDERS`, or an address to `ADDRESSES`. A folder's name then passes in
every path. A name on your list has no exception.

## Run the checks

```sh
npm test                      # the plugin's tests (claude plugin test)
npm run validate              # the plugin validator
bin/typecheck.sh              # the type check
pre-commit run --all-files    # all the pre-commit hooks, on every file
bin/test-typecheck.sh         # declaration and committed-tip regression tests
bin/test-check-private.sh     # the private pattern tests
bin/test-pre-push.sh          # the push hook's tests (needs TruffleHog)
bin/test-live-check.sh        # the live check's tests (no session, no login)
```

`bin/typecheck.sh` checks the plugin's hooks, declaration files and tests, and
the live check's probe. It needs the engine's type declarations, which exist only
where Claude Code has loaded its plugin-authoring skill in a logged-in
session, so CI cannot run it. Run it before each push (the push hook does).
Set `CLAUDE_CODE_TYPES` to the path of `claude-code.d.ts` to use another copy.

CI runs the pre-commit hooks, the plugin and marketplace validators, the
plugin's tests and the live check's tests on every pull request, and TruffleHog
on every push and pull request.

## The live check

The pings depend on how Claude Code behaves: a request made from a helper
reads the helper's cache, and renews it. The tests use a stand-in for Claude
Code, so they cannot notice when a new version changes that. The live check
asks real headless sessions with the plugin from your checkout. Run it to check
a new version of Claude Code. It needs `claude` and `python3`.

```sh
# the claude on your PATH
CLAUDE_CONFIG_DIR=<folder with a login> bin/live-check.sh
# another version
CLAUDE_CONFIG_DIR=<folder with a login> bin/live-check.sh <claude binary>
```

To give a folder of its own a login, run `claude auth login` with
`CLAUDE_CONFIG_DIR` set to it. Only the login of that folder is used: its
settings, its installed plugins and a key in your environment do not count.
The sessions are saved in that folder, as other sessions are.

A start takes about 10 minutes and costs at most 5 dollars in API prices. It
checks that a waiting helper with every tool, and one with a limited list of
tools, read their cache back after two pings; that without the plugin a helper
does not; that the pings are small and far enough apart; and that they leave no
trace in the conversations.

Each check prints `passed`, `failed` or `not measured`, with its numbers. The
script exits 0 only when every check passed. `not measured` means that the runs
gave no answer. For example, a helper did not do its steps, the computer slept,
or a new version gives its numbers in a form that the script does not know. The
line says why, and the files of the runs are in the folder that the script
names.

## Run the evals

The cases in `agent-keepalive/evals/` check what Claude does with
`/agent-keepalive`, up to its first answer. The later steps of an audit need
your yes in the same session, which an eval cannot give: check those by hand.

The evals call a model. They need a login and they cost tokens: a full run is
24 runs, about $1 at list price. They are not part of CI.

```sh
claude plugin eval ./agent-keepalive --scaffold \
  --allow-tools mcp__agent-keepalive__optimize \
  --model claude-sonnet-5-6 --ablation none --no-publish --max-cost-usd 3
```

- Keep the `./`: without it, an installed plugin of that name is tested.
- `--scaffold` lets `evals/made-up-logs.sh` put made-up session logs into the
  eval run's own configuration folder. No case reads your logs. The script
  relies on where Claude Code 2.1.358 keeps that folder: if the three cases
  that call it fail after an update, look there first.
- `--allow-tools` lets Claude call the plugin's own tool.
- The first run asks whether you trust the plugin. Where there is no terminal
  to ask in, add `--trust-plugin`.
- A case passes when all its checks pass in all three of its runs.
- A model does not do the same each time: now and then it calls a tool where
  the skill says to call none (seen in 1 of 34 runs). Run a red case again with
  `--case <name> --runs 10` before you look for a fault in your change.
- Results go to `agent-keepalive/evals/results/`, which git ignores.

## Branches

Development is trunk-based.

- `main` is the trunk. It stays releasable.
- Work on a short-lived branch named `feature/...`, `fix/...` or `chore/...`.
  One branch, one pull request.
- Keep the branch up to date with `main`. Pull requests are squash-merged.
- `stable` is protected. It only fast-forwards to a release tag, and installs
  follow it. Release notes go in each GitHub Release.

To release, follow [the checklist](docs/release.md); `bin/test-install.sh`
checks the installed release.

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
as committed. It refuses the push on a finding, on a file that TruffleHog could
not read whole, and on a type error. A commit that removes a secret, or changes
other lines of a file that already holds one, is not refused. TruffleHog skips
pictures, PDFs, fonts, sound, video and compiled programs, and archives that
need a password or lack their end, without a word: look at such a file yourself
before you push it.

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
bin/test-report-version.sh    # the tests of the issue for a new Claude Code version
```

`bin/typecheck.sh` checks the plugin's hooks, declaration files and tests, and
the live check's probe. It needs the engine's type declarations, which exist only
where Claude Code has loaded its plugin-authoring skill in a logged-in
session, so CI cannot run it. Run it before each push (the push hook does).
Set `CLAUDE_CODE_TYPES` to the path of `claude-code.d.ts` to use another copy.

CI runs the pre-commit hooks, the plugin and marketplace validators, the
plugin's tests, the live check's tests and the tests of `bin/report-version.sh`
on every pull request, and TruffleHog on every push and pull request.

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

## New Claude Code versions

Every six hours the `New Claude Code` workflow looks for a new version of Claude
Code on npm. On a version that has not passed yet on the newest commit of
`main`, it sees that the version starts, and runs both validators, the plugin's
tests and the install check (`bin/test-install.sh`, on the released plugin). To
check a version of your choice, start it by hand: on GitHub under Actions, "New
Claude Code", "Run workflow".

When a check fails, the workflow opens an issue, "Claude Code <version>: checks
fail", which names the checks and links the run. It opens one for each version at
most, also after you close it. A fault of the network can fail the install check,
so check the version once more first. The workflow does that by itself every six
hours, but only while the version is the newest one. After that, start it by hand
with the version: a run on another version says nothing about this one. When the
version changed something that the plugin uses, change the plugin in a pull
request, and make a release, since installs follow `stable`.

A run that is red with no issue did not get as far as the checks (npm did not
answer, for example), or could not open the issue. The next run tries again. When
that one is red too, read its log.

The workflow has no login, so it cannot see whether the pings still keep a real
cache. The live check above can: run it on the new version too.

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

## Mutation testing

A mutation run changes the code under `agent-keepalive/hooks/` in small ways
and runs the tests on each change. A change that no test notices has
survived: it shows a gap in the tests.

The `Mutation` workflow runs it:

- on a pull request that changes `agent-keepalive/hooks/`, over the changed
  lines only. It also starts on a change of `bin/mutation/`, of its workflow
  file or of `package-lock.json`. With no changed line under `hooks/`, it says
  that there is no change to test, and passes;
- by hand, over the whole code: on GitHub under Actions, "Mutation", "Run
  workflow", or with `gh workflow run mutation.yml`. If the whole does not fit
  in one start, the input `part` picks the piece (`-f part=2`), and the summary
  says which part it is. The input `only` takes files and lines
  (`-f only=hooks/core/reminder.ts:20-30`).

The job summary has the counts for each file and a row for each change: the
file, the place as `line:column`, what was changed, and the result: caught,
survived, timed out or not run. A change timed out when the tests did not end
in time. A change was not run when its job had no time left. Survivors do not
fail the run. The run fails when it could not test: the tests fail without a
change, no test ran, or the tool broke. The summary then says why. When tests
fail without a change, it names them.

A change is tested in up to three stages, and stops at the first that fails:

1. the quick tests named for the file (for `hooks/core/optimize.ts` these are
   `optimize-core-*`);
2. all quick tests;
3. the slow tests.

A test file is quick when its tests take under 2 s. A change survives only
after all the stages.

The tool is in `bin/mutation/`. It needs Node.js and the packages of `npm ci`,
and nothing else. To run it on your computer, over a few lines, from the plan
to the table:

```sh
npm run test:mutation         # the tool's own tests
node bin/mutation/cli.mjs plan --out tmp/plan.json \
  --only hooks/core/reminder.ts:40-45 --jobs 1
node bin/mutation/cli.mjs run --plan tmp/plan.json --shard 1 \
  --budget 3600 --out tmp/results/1.jsonl
node bin/mutation/cli.mjs report --plan tmp/plan.json --results tmp/results
```

- `run` starts no change after `--budget` seconds (720 when none is given).
- Without `--jobs 1`, `plan` may share the changes among several jobs. Each
  job then needs its own `run`, with `--shard` from 1 up, before `report`.
- `report` reads every result file in its folder: empty `tmp/results/` before
  you test another plan.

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

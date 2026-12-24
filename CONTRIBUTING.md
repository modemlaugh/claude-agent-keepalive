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

## Run the checks

```sh
npm test                      # the plugin's tests (claude plugin test)
npm run validate              # the plugin validator
bin/typecheck.sh              # the type check
pre-commit run --all-files    # all the pre-commit hooks, on every file
bin/test-typecheck.sh         # declaration and committed-tip regression tests
bin/test-pre-push.sh          # the push hook's tests (needs TruffleHog)
```

`bin/typecheck.sh` checks the plugin's hooks, declaration files and tests.
It needs the engine's type declarations, which exist only
where Claude Code has loaded its plugin-authoring skill in a logged-in
session, so CI cannot run it. Run it before each push (the push hook does).
Set `CLAUDE_CODE_TYPES` to the path of `claude-code.d.ts` to use another copy.

CI runs the pre-commit hooks, the plugin and marketplace validators and the
tests on every pull request, and TruffleHog on every push and pull request.

## Mutation testing

A mutation run changes the code under `agent-keepalive/hooks/` in small ways
and runs the tests on each change. A change that no test notices has
survived: it shows a gap in the tests.

The `Mutation` workflow runs it:

- on a pull request that changes `agent-keepalive/hooks/`, over the changed
  lines only;
- by hand, over the whole code. If the whole does not fit in one start, the
  input `part` picks the piece, and the summary says which part it is. The
  input `only` takes files and lines, as `hooks/core/reminder.ts:20-30`.

The job summary has the counts for each file and a row for each change:
caught, survived, timed out or not run. A change timed out when the tests did
not end in time. A change was not run when its job had no time left.
Survivors do not fail the run. The run fails when it could not test: the
tests fail without a change, no test ran, or the tool broke.

For each change the run first uses the quick tests named for the file (for
`hooks/core/optimize.ts` these are `optimize-core-*`), and all the other
tests only if the change survives them.

The tool is in `bin/mutation/`. It needs Node.js and the packages of `npm ci`,
and nothing else.

```sh
npm run test:mutation         # the tool's own tests
node bin/mutation/cli.mjs plan --out tmp/plan.json --only hooks/core/reminder.ts
node bin/mutation/cli.mjs run --plan tmp/plan.json --shard 1 --out tmp/1.jsonl
```

## Branches

Development is trunk-based.

- `main` is the trunk. It stays releasable.
- Work on a short-lived branch named `feature/...`, `fix/...` or `chore/...`.
  One branch, one pull request.
- Keep the branch up to date with `main`. Pull requests are squash-merged.
- `stable` is protected. It only fast-forwards to a release tag, and installs
  follow it. Release notes go in each GitHub Release.

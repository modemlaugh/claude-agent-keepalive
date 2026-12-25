# Release checklist

The maintainer decides whether to make a release, and whether a trial in
normal work comes first. Nothing below starts without that decision.

A release is a version in `plugin.json`, a `v<version>` tag on `main`, a
GitHub Release, and the `stable` branch moved to the tag. Installs follow
`stable`, so users get the release at step 6, not before.

## Claude Code versions

| What | Runs on |
|---|---|
| Tests and validator in CI | the version that `package.json` names; `npm test` and `npm run validate` use it too |
| Checks of each new version, `new-claude-code.yml` | the newest Claude Code on npm, every six hours |
| Tests on the release | the newest Claude Code, as installed: `claude plugin test agent-keepalive` |
| Live check, `bin/live-check.sh` | the newest Claude Code, and the oldest supported one |
| Install check, `bin/test-install.sh` | the newest Claude Code |

The oldest supported version is `MIN_VERSION` in
`agent-keepalive/hooks/core/index.ts`, today 2.1.339.

## Steps

1. **Version.** Start a branch from `main`. Set the new version in
   `agent-keepalive/.claude-plugin/plugin.json`. In `CHANGELOG.md`, give the
   "Unreleased" part the release's heading. In `docs/install.md`, "Go back to
   an earlier version", set the tag to the release before this one.
2. **Check.** On that branch, run `npm test`,
   `claude plugin test agent-keepalive`, `npm run validate` and
   `bin/typecheck.sh`. Then run
   [the live check](../CONTRIBUTING.md#the-live-check), once for each of its
   two versions. It needs a folder with a login:

   ```sh
   # the newest, as installed
   CLAUDE_CONFIG_DIR=<folder> bin/live-check.sh
   # the oldest supported one
   CLAUDE_CONFIG_DIR=<folder> bin/live-check.sh <claude binary>
   ```

   Then see that new Claude Code versions are still checked: `gh workflow list
   --all` shows `New Claude Code` as active. GitHub turns a schedule off after 60
   days without activity in the repository; `gh workflow enable
   new-claude-code.yml` turns it on again.

3. **README.** In the Status part of `README.md`, set the version, the
   oldest supported version, and the versions that this release was tested
   on. Name only what ran. Where a part did not change and was not tested
   again, say when it was last tested. Open the pull request, and merge it
   when CI passes. The merged commit on `main` is the candidate.
4. **Trial**, when the maintainer asked for one. Use the candidate in normal
   work before `stable` moves. Clone it once:

   ```sh
   git clone https://github.com/modemlaugh/claude-agent-keepalive.git <clone>
   ```

   For each candidate, get its commit and check it out:

   ```sh
   git -C <clone> fetch origin
   git -C <clone> checkout <candidate commit>
   ```

   Then start each session of the trial with that copy, by its full path:

   ```sh
   claude --plugin-dir <clone>/agent-keepalive
   ```

   It takes the place of the installed version in those sessions. A fault
   means a fix in a new pull request, a new candidate, and steps 2 to 4
   again.
5. **Tag and release notes.** The candidate was made on GitHub, so fetch it
   first. Tag it, and push the tag:

   ```sh
   git fetch origin
   git tag v<version> <candidate commit>
   git push origin v<version>
   ```

   Make the GitHub Release for the tag. Its notes say what changed for a
   user, the known limits, the oldest supported version, what was tested
   live and on which versions, and how to update. A tag never moves.
6. **Move `stable`** forward to the tag:

   ```sh
   git push origin "v<version>^{commit}:refs/heads/stable"
   ```

   Never with `--force`. Git refuses a push that is not a fast-forward.
7. **Check the installed release:**

   ```sh
   bin/test-install.sh v<version>
   ```

   It installs from GitHub into an empty configuration and compares every
   file with the tag. It turns the plugin off and on, removes it, goes back
   to the version before, and updates from that version. It needs `git`,
   `python3`, `claude` and the network, and no login.
   If it fails, users may have a bad install: fix it with a new release.

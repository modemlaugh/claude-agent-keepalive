# Install and manage agent-keepalive

Needs Claude Code 2.1.339 or later. On an older version the plugin does
nothing and says so once when a session starts.

## Install

In Claude Code:

```text
/plugin marketplace add modemlaugh/claude-agent-keepalive
/plugin install agent-keepalive@claude-agent-keepalive
```

Installs follow the `stable` branch. See the [changelog](../CHANGELOG.md)
for release changes.

## Update

For auto-update, open `/plugin`, then **Marketplaces**, and select
`claude-agent-keepalive`. Turn on auto-update. Claude Code leaves it off for
marketplaces like this one; the plugin cannot turn it on. With it on, Claude
Code gets a new version in the first ten minutes or so of a new session.

To update by hand, run in a terminal:

```sh
claude plugin marketplace update claude-agent-keepalive
claude plugin update agent-keepalive@claude-agent-keepalive
```

After an update, run `/reload-plugins` in each running session, or restart it.

## Turn it off

To disable it until you enable it again, run in a terminal:

```sh
claude plugin disable agent-keepalive@claude-agent-keepalive --scope user
```

To disable it for one project, run from that project's folder:

```sh
claude plugin disable agent-keepalive@claude-agent-keepalive --scope project
```

This writes `false` for the plugin into the project's `.claude/settings.json`. To
keep the choice to yourself, use `--scope local`. To turn it on again, use the
same scope, for example:

```sh
claude plugin enable agent-keepalive@claude-agent-keepalive --scope user
```

Restart running sessions after changing whether the plugin is enabled.
You can also disable it in `/plugin`.

To stop the pings in one session only, type `/agent-keepalive off` there. See
[Off for one session](../README.md#off-for-one-session).

## Remove it

In a terminal, for the default user installation:

```sh
claude plugin uninstall agent-keepalive@claude-agent-keepalive
```

If you turned it off or on for a project, that project has an entry of its own:
run the same command in its folder with `--scope project`. The plugin's data (its
log, and the last audit's file of numbers) goes with the last entry. To keep it:

```sh
claude plugin uninstall agent-keepalive@claude-agent-keepalive --keep-data
```

Restart running sessions. You can also uninstall it in `/plugin`.

## Go back to an earlier version

Marketplace installs follow `stable`, so there is no command that installs an
older version. You can load one from a copy of its tag. Clone it once:

```sh
git clone --branch v0.3.0 https://github.com/modemlaugh/claude-agent-keepalive.git
```

Then start Claude Code with that copy, by its full path:

```sh
claude --plugin-dir <the clone>/agent-keepalive
```

It takes the place of the installed version, in the sessions that you start this
way. The [changelog](../CHANGELOG.md) lists the versions.

## The status mark and reminder

The status line ends with `♨️N` when N helpers have caches that a ping has kept
warm. It clears when none qualify. It updates while the session is idle, too.
A ping starts no agent; the helper and its parent get no message from it.

See the README for [foreground waits](../README.md#a-helper-waiting-in-the-foreground)
and [first requests](../README.md#a-helper-on-its-first-request), which limit
what a ping can keep warm.

When a cache audit is due, a pop-up appears at session start, at most once in
24 hours for the whole computer. It costs no tokens and starts no audit.
See [the reminder](../README.md#the-reminder) to change its interval or stop it.

## The log

The plugin writes one JSON object per line in
`<plugin data folder>/logs/<session id>.jsonl`. Claude Code supplies the data
folder as `CLAUDE_PLUGIN_DATA`. The CLI describes persistent data as
`~/.claude/plugins/data/{id}/`.

Each file keeps its last 5,000 lines. At session start, files older than 30 days
are removed if the engine offers file removal. If a write fails, the first
failure in that session shows a pop-up; the plugin keeps working.

| Event | What it says |
|---|---|
| `ping` | A ping's outcome, times, token counts, cost and spend so far; a failed ping has a reason code. |
| `stop` | The plugin gave a helper up until its next request, and why: its cache is gone (`cold`), more pings would cost more than they save (`exhausted`), a ping did not keep the cache (`suspended`), or its agent type's pings read nothing in this project (`unshared`). |
| `skip` | No slot is free, calls are in back-off, or Claude Code refused the ping. A refused ping sends nothing. |
| `return` | What became of the cache of a wait that had pings: read back whole (`whole`), in part (`part`) or not (`lost`), the helper made no further request (`none`), or it could not be measured (`unknown`). `/agent-keepalive metrics` adds these up. |
| `calibrate` | The ping time changed, or the plugin stopped pinging an agent type in a project or is trying it again. |

Every line has a time and session id. Helper lines also name the helper, its
last-request time, model and cache lifetime. Pending-tool fields name the tool,
its time limit and whether it runs in the background. Stop and skip reasons
are logged once per helper, last request and reason. A ping is logged once
when its outcome is known.

The log holds names and numbers only: no message text, prompt, reply, tool
input or error text. It is separate from the audit's files of numbers; see
[what reaches Claude](../README.md#an-audit-of-your-cache-settings).

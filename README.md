# agent-keepalive

A Claude Code plugin that keeps a waiting helper agent's prompt cache warm.

Claude Code's helper agents (subagents) use the five-minute prompt cache. A
helper often waits longer than that inside its own task: blocked on a long
command, or waiting on a background job it started. Its cache then expires,
and its next request writes its whole context to the cache again, which
costs many times what a cache read costs.

Just before a waiting helper's cache expires, agent-keepalive makes one small
model request that starts with the helper's own conversation and ends with a
short prompt. The request reads, and so renews, the helper's cached prefix.
Its reply is cut off after one token. The helper itself is not touched, and no
notice of the ping reaches it or its parent.

## Agent types with limited tools

A ping is the same for every agent type, so a helper whose agent type limits
its tools (a `tools:` list in its definition) stays warm too. Version 0.1.x
pinged with forks, which could not read such a helper's cache, and gave up on
these agent types. What 0.1.x learned about them no longer counts.

The plugin still checks what its pings read. When two pings of one agent type
in a row were in time and read less than a tenth of the cache in a project, it
stops pinging helpers of that type in that project. It tries the type again
after 30 days. The log records when it stops pinging a type and when it starts
again.

## When Claude Code refuses a ping

Claude Code does not allow a ping of every helper. For example, it refuses one
when 16 or more other agents answered since the helper did, and when the
plugin was loaded after the helper's last request. A refused ping sends
nothing. The plugin notes it once in its log and tries again every five
seconds. If Claude Code still refuses when it is too late to renew the cache,
the plugin leaves the helper alone until its next request, and the cache
expires as it would without the plugin.

## A helper waiting in the foreground

When a helper waits for a tool call in the foreground, a ping does not read the
helper's last message (its latest tool result), so that message is not kept
warm. The rest is, until the pings have cost as much as they save. When the
last message is large, the status line does not count the helper.

## A helper on its first request

The same holds for a helper that has made only one request, for example one
whose whole task is a single long command: a ping reads the helper's system
prompt and tools, and not its one message. When that message is so large that
the first ping costs more than it saves, the plugin notes it in its log and
leaves the helper alone until its next request.

## Off for one session

| You type | What happens |
|---|---|
| `/agent-keepalive off` | this session starts no new ping |
| `/agent-keepalive on` | pings are allowed again |

Both cost no tokens, and answer at once when Claude is not working. Typed while
Claude works, a command is answered when that turn ends, so a helper that Claude
waits for in the foreground keeps its pings until then. A ping that was already
sent runs to its end, and its cost is logged. While the pings are off, the
status line shows no ♨️.

The choice lasts as long as the session runs in this Claude Code process. It
holds over a `/compact` and a `/reload-plugins`. After a `/clear`, or a resume
of another session, the pings are on. They are also on after you quit Claude
Code, even when you resume the same session. A helper whose cache expired while
the pings were off gets none until its next request.

## What the pings saved

`/agent-keepalive metrics` tells you what the pings saved and what they cost, in
this session and in the last 30 days on this computer. It costs no tokens, and
answers at once when Claude is not working. For example:

```
This session:
The pings kept the cache for 8 of 9 waits longer than 5 minutes.
Saved: about 2.3 million tokens. The pings cost about 190,000.
```

The numbers are measured, not guessed. After each wait that it pinged, the
plugin looks at how much of its cache the helper read back, and logs it. The
command reads only the plugin's own logs, never a session log.

- Tokens are counted as input tokens at API prices. The usage limits of a
  subscription can count the cache in another way.
- Only a wait that lasted longer than the cache saves anything. The cost counts
  the pings of shorter waits and of lost ones too.
- A wait that could not be measured is never counted as saved, but its pings
  count as cost. That happens when the token counts cannot tell what the helper
  read back, when you quit Claude Code while it waits, or when a helper that
  `claude -p` runs in the foreground only gives its answer after the wait.
- The saving can be somewhat too high: the plugin takes it that without the
  pings the whole cache would have been written again, but the part that your
  other sessions keep warm (tools and system prompt) would not.
- Waits are measured from this version on.

## An audit of your cache settings

`/agent-keepalive optimize` finds where the prompt cache wastes tokens, and what
would mend it. The plugin measures your past sessions, and Claude judges the
numbers. `/agent-keepalive optimize 90` looks at the last 90 days (1 to 365; 30
when you give no number).

**Where it looks.** At all your Claude Code projects on this computer, not only
the one that you are in: their session logs are together in `~/.claude/projects`.
It also looks at the cache settings in your settings files, in your projects and
in your agent files.

**Where a change can go.** Nothing changes unless you say yes to that change.

| Place | The change applies to |
|---|---|
| your settings file, `~/.claude/settings.json` | all your projects |
| the settings file of one project | only that project |
| one agent file | only that type of helper |
| a script that starts `claude -p` | only the runs of that script; you add the line |

**What happens:**

1. Claude tells you what the command is for, where it looks, what the plugin will
   take from the logs, what of it reaches Claude, and where a change can go. Then
   it asks. No log is opened before you answer.
2. The plugin gives Claude a report of numbers: for your main conversations,
   your headless runs (`claude -p` and the Agent SDK) and your helpers, how
   often they waited, how often the cache was gone after a wait, and what the
   cache would have cost with each choice. The same by model, agent type and
   project folder. There is no advice in it.
3. Claude looks at your settings, looks up the current prices and settings in
   the documentation, and tells you what it would change and why. It can be this
   plugin's pings, or five minutes or one hour for everything, for one project,
   for one agent type or for the runs that a script starts. "Change nothing" is
   an answer too.
4. For each change Claude shows you the line and the file, and edits the file
   only if you say yes.

**What it reads.** From the logs on this computer: the times, the token counts,
the models, the message ids, the project folders, how each run was started,
whether a helper made the request, and the helper's agent type. It keeps and
shows no text of a message. The plugin sends nothing anywhere, and makes no
model call for this.

**What reaches Claude.** The report, as with every tool, and a file that Claude
can read, with one line for each run: its times, its models, its token counts and
costs, its project folder and its agent type. So the names of all project folders
and agent types in these logs can reach Claude. The file is `audit.jsonl` in the
plugin's data folder; a very long history has more beside it, `audit-2.jsonl` and
so on. They stay on your computer until the next audit writes over them, and you
can delete them at any time.

The costs are estimates in API price ratios. The report does not see runs that
keep no log, logs that Claude Code has removed (after 30 days by default), or
sessions on other computers and in the cloud.

### The reminder

Models, prices and settings change, so the plugin reminds you to run the audit:
when this computer has had none yet, and again 30 days after the last one. It is
a short pop-up when a session starts, at most once a day, until you run the audit
or turn the reminder off. It costs no tokens and starts nothing by itself. There
is one reminder for the computer, not one for each project.

| You type | What happens |
|---|---|
| `/agent-keepalive reminder` | says whether it is on, when the last audit ran and when the next reminder is due |
| `/agent-keepalive reminder 90` | reminds you 90 days after each audit (1 to 365), and turns the reminder on |
| `/agent-keepalive reminder off` | turns it off, the one before your first audit too |
| `/agent-keepalive reminder on` | turns it on again with the number of days that you had |

## Requirements

Claude Code 2.1.339 or later. On an older version the plugin does nothing,
and says so once when a session starts.

## Status

Version 0.5.1. Each release is a `v<version>` tag, and the `stable` branch
moves to it. Installs follow `stable`. The oldest supported version of Claude
Code is 2.1.339.

For version 0.5.1:

- The automated tests ran on Claude Code 2.1.358 and 2.1.351.
- The [live check](CONTRIBUTING.md#the-live-check) of the pings passed on
  2.1.358 with Sonnet 5.6 and on 2.1.339 with Sonnet 5.5.
- `/agent-keepalive optimize` was tested live on 2.1.358 with Sonnet 5.6, from
  its first text to its advice. On 2.1.339 only the first text was tested.

`/agent-keepalive metrics`, `off` and `on` were last tested live while 0.5.0 was
built, on 2.1.358 and 2.1.339. The reminder was last tested live for 0.4.0, on
2.1.357 and 2.1.339.

Before 0.4.0, the pings were tested on 2.1.355 with Sonnet 5.6, with a helper
that waited ten minutes in the foreground after a large last message. Before
that, on 2.1.354 with Opus 5.6 and Sonnet 5.6, helpers of an agent type with
limited tools and a helper with every tool stayed warm through a wait of ten
minutes, and a helper whose pings Claude Code refused did not. The plugin covers
subagents. Agent-team teammates are not tested yet.

## Install

```
/plugin marketplace add modemlaugh/claude-agent-keepalive
/plugin install agent-keepalive@claude-agent-keepalive
```

The [install guide](docs/install.md) says how to update by hand or
automatically, how to turn the plugin off or remove it, and what the mark in the
status line and the log mean. The [changelog](CHANGELOG.md) lists what each
release changed.

## License

MIT. See [LICENSE](LICENSE).

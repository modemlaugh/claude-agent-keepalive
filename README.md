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

## Advice on the cache lifetime

`/agent-keepalive optimize` looks at your past sessions and says which prompt
cache lifetime would have cost least, five minutes or one hour, for each kind
of run: your main conversations, headless runs (`claude -p` and the Agent SDK)
and helpers. `/agent-keepalive optimize 90` looks at the last 90 days (1 to
365; 30 when you give no number).

1. Claude tells you how many session logs there are and how large they are, and
   what the plugin will take from them. Then it asks. No log is opened before
   you answer.
2. You get a table and one recommendation for each kind of run. "Change
   nothing" is one of them.
3. When a setting should change, Claude shows you the line and the file, and
   edits the file only if you say yes.

**What it reads.** From the logs on this computer: the times, the token counts,
the models, the message ids, the project folders, how each run was started and
whether a helper made the request. It keeps and shows no text of a message. The
plugin sends nothing anywhere, and makes no model call for this.

**What reaches Claude.** The report, as with every tool: counts, token sums and
percentages, the cache settings with their values and where they come from, the
path of your settings file, and the paths of at most five project folders for
each of the two groups of headless runs.

The costs are estimates in API price ratios. The report does not see runs that
keep no log, logs that Claude Code has removed (after 30 days by default), or
sessions on other computers and in the cloud.

## Requirements

Claude Code 2.1.339 or later. On an older version the plugin does nothing,
and says so once when a session starts.

## Status

Version 0.3.0. Each release is a `v<version>` tag, and the `stable` branch
moves to it. Installs follow `stable`.

Last tested with Sonnet 5.6: the advice on Claude Code 2.1.355 and 2.1.356, and
the pings on 2.1.355, with a helper that waited ten minutes in the foreground
after a large last message. Before that, on 2.1.354 with Opus 5.6 and Sonnet
5.6, helpers of an agent type with limited tools and a helper with every tool
stayed warm through a wait of ten minutes, and a helper whose pings Claude Code
refused did not. The plugin covers subagents. Agent-team teammates are not
tested yet.

## Install

```
/plugin marketplace add modemlaugh/claude-agent-keepalive
/plugin install agent-keepalive@claude-agent-keepalive
```

To get new versions by themselves, turn on auto-update: in `/plugin`, open the
**Marketplaces** tab and select `claude-agent-keepalive`. Claude Code leaves it
off for marketplaces like this one, and a plugin cannot change that.

To update by hand, run this in a terminal:

```
claude plugin marketplace update claude-agent-keepalive
claude plugin update agent-keepalive@claude-agent-keepalive
```

After an update, a running session needs `/reload-plugins` or a restart.

To turn it off, disable or uninstall it in `/plugin`.

## What you see

- While the plugin keeps at least one helper's cache warm, the status line
  ends with ♨️ and the number of those helpers.
- A ping is one model request, and starts no agent. The helper and its parent
  get no message and no notice from it.
- Each ping, each helper the plugin stops or skips, and each change it learns
  (its ping time, an agent type it stops pinging in a project) is logged as
  one JSON line in the plugin's data folder, `logs/<session id>.jsonl`: names
  and numbers only, never the text of a message.

## License

MIT. See [LICENSE](LICENSE).

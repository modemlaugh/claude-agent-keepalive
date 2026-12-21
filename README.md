# agent-keepalive

A Claude Code plugin that keeps a waiting helper agent's prompt cache warm.

Claude Code's helper agents (subagents) use the five-minute prompt cache. A
helper often waits longer than that inside its own task: blocked on a long
command, or waiting on a background job it started. Its cache then expires,
and its next request writes its whole context to the cache again, which
costs many times what a cache read costs.

Just before a waiting helper's cache expires, agent-keepalive forks the
helper. The fork makes one small request that reads, and so renews, the
helper's cached prefix. The helper itself is not touched, and no notice of
the ping reaches it or its parent.

## Agent types with limited tools

A ping of a helper whose agent type limits its tools can read none of the
helper's cache, as seen on the Claude Code release used to build and test
this plugin. A later ping of such a helper can read a small part of the
cache and write the rest again, so the plugin counts a ping that wrote the
cache again in time and read less than a tenth of it as reading nothing.
After two pings of one agent type in a row read nothing in a project, the
plugin stops pinging helpers of that type in that project. It tries the
type again after 30 days. The log records when it stops pinging a type and
when it starts again.

## Status

Version 0.1.0, the first build (issue #1). Each release is a `v<version>`
tag, and the `stable` branch moves to it. Installs follow `stable`, so the
install below works once the first release has moved `stable` there.

Built on Claude Code 2.1.332, and last tested on 2.1.354 with Opus 5.6 and
Sonnet 5.6. The plugin covers subagents. Agent-team teammates are not tested
yet.

In tests on Claude Code 2.1.332, a fork shared its helper's cache when the
helper had the session's full tool list, and read none of it for a helper of
an agent type that limits its tools (see "Agent types with limited tools").
A live check on Claude Code 2.1.345 saw the same, and the plugin stopped
pinging that agent type after two such pings. A check on 2.1.354 saw the same
sharing: pings reused the cache of full-tool helpers on Opus 5.6 and Sonnet
5.6, and read none of a tool-limited helper's.

## Install

```
/plugin marketplace add modemlaugh/claude-agent-keepalive
/plugin install agent-keepalive@claude-agent-keepalive
```

To turn it off, disable or uninstall it in `/plugin`.

## What you see

- While the plugin keeps at least one helper's cache warm, the status line
  ends with ☀️ and the number of those helpers.
- A ping is a fork of the helper that makes one request. The helper and
  its parent get no message and no notice from it. The plugin refuses
  each tool call of a ping; if a ping's request runs a server-side tool,
  which the plugin cannot refuse, the plugin stops pinging that helper.
- Each ping, each helper the plugin stops or skips, and each change it learns
  (its ping time, an agent type it stops pinging in a project) is logged as
  one JSON line in the plugin's data folder, `logs/<session id>.jsonl`: names
  and numbers only, never the text of a message.

## License

MIT. See [LICENSE](LICENSE).

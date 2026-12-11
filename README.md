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

## Status

Version 0.1.0, the first build (issue #1). Each release is a `v<version>`
tag, and the `stable` branch moves to it. Installs follow `stable`, so the
install below works once the first release has moved `stable` there.

Built and tested on Claude Code 2.1.332. The plugin covers subagents.
Agent-team teammates are not tested yet.

In tests on Claude Code 2.1.332, a fork shared its helper's cache when the
helper had the session's full tool list. For a helper of an agent type that
limits its tools, the fork's request read none of the helper's cache, so a
ping would cost more than it saves. The plugin learns such agent types: after
two pings of one type in a row read nothing, it stops pinging helpers of that
type, and it tries the type again after 30 days.

## Install

```
/plugin marketplace add modemlaugh/claude-agent-keepalive
/plugin install agent-keepalive@claude-agent-keepalive
```

To turn it off, disable or uninstall it in `/plugin`.

## What you see

- While the plugin keeps at least one helper's cache warm, the status line
  ends with ☀️ and the number of those helpers.
- A ping is a fork of the helper that makes one request and runs no tool.
  The helper and its parent get no message and no notice from it.
- Each ping, each helper the plugin stops or skips, and each change it learns
  (its ping time, an agent type it stops pinging) is logged as one JSON line
  in the plugin's data folder, `logs/<session id>.jsonl`: names and numbers
  only, never the text of a message.

## License

MIT. See [LICENSE](LICENSE).

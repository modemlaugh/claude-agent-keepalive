# agent-keepalive

A Claude Code plugin that keeps a waiting helper agent's prompt cache warm.

Claude Code's helper agents (subagents and agent-team teammates) use the
five-minute prompt cache. A helper often waits longer than that inside its
own task: blocked on a long command, or waiting on a background job it
started. Its cache then expires, and its next request writes its whole
context to the cache again, which costs many times what a cache read costs.

Just before a waiting helper's cache expires, agent-keepalive forks the
helper. The fork makes one small request that reads, and so renews, the
helper's cached prefix. The helper itself is not touched, and no notice of
the ping reaches it or its parent.

## Status

In development. There is no release yet. The first build is tracked in
issue #1.

## License

MIT. See [LICENSE](LICENSE).

## Install

```
/plugin marketplace add modemlaugh/claude-agent-keepalive
/plugin install agent-keepalive@claude-agent-keepalive
```

There is no release yet, so the install does not work until the first one.

# Changelog

What each release changed for you. The full notes are in the GitHub Release that
each heading links to. Dates are in UTC.

## [0.5.1](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.5.1) — 2026-12-26

- `/agent-keepalive optimize` now says at the start what it is for, which
  projects it looks at, and where a change can go (#89).
- The audit's report no longer says that `--bare` runs keep no log (#88).

## [0.5.0](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.5.0) — 2026-12-25

- `/agent-keepalive metrics` tells what the pings saved and what they cost, as
  measured in each wait (#2).
- `/agent-keepalive off` stops the pings for one session, and `on` allows them
  again (#2).
- When a Claude Code lacks something that the plugin uses, your session goes
  on, and only what needed it is lost (#5).
- A helper that the agent list lacks for a moment gets no ping past its limit
  (#76), and the ♨️ mark comes back after a clock error (#77).

## [0.4.0](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.4.0) — 2026-12-24

- The cache audit now gives Claude measurements to judge, with a file of
  numbers for each run; project folders and agent types can reach Claude (#59).
- A pop-up reminds you to run the audit, with a choice of interval or off (#60).

## [0.3.0](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.3.0) — 2026-12-23

- `/agent-keepalive optimize` gives cache lifetime advice from local logs (#55).
- Helpers with a large last message keep the rest of their cache warm (#54).

## [0.2.1](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.2.1) — 2026-12-22

- The ♨️ mark appears and clears while the session is idle (#49).
- A ping that renews nothing is no longer repeated (#48).

## [0.2.0](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.2.0) — 2026-12-22

- Pings keep helpers with limited tools warm; refused pings send nothing (#34).
- Damaged saved state no longer stops pings or hides the mark (#42, #43).
- The status mark is now ♨️ (#46).
- Needs Claude Code 2.1.339; helpers on their first request stay cold (#48).

## [0.1.1](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.1.1) — 2026-12-21

- Correct cache-read prices for newer models prevent giving up too early and
  correct the log's `spent` figure (#38).

## [0.1.0](https://github.com/modemlaugh/claude-agent-keepalive/releases/tag/v0.1.0) — 2026-12-14

- First release: keeps waiting helpers' caches warm with small fork requests
  before expiry, with a cost limit, a log and a status mark (#1).

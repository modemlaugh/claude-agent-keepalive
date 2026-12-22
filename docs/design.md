# agent-keepalive: design

This is the specification that the code and its tests are built from. Issue #1
says what the plugin does, and issue #34 how a ping is made; this file says
exactly how. When the code and this file disagree, one of them is wrong: fix
it, in the same pull request.

## Layout

- `agent-keepalive/`: the plugin.
  - `.claude-plugin/plugin.json`: the manifest (`agent-keepalive`).
  - `hooks/hooks.json`: names the hooks module, `./register.ts`.
  - `hooks/register.ts`: the wiring. Every call to the engine (`$`) is here.
  - `hooks/core/`: the core. Pure functions over plain JSON data: no `$`, no
    clock, no I/O. Its entry is `hooks/core/index.ts`, whose exported types
    and function signatures are the frozen interface below.
  - `types/index.d.ts`: the plugin's `$.state` contract.
  - `tests/`: the tests, run by `claude plugin test agent-keepalive`.
    `tests/core-*.test.ts` test the core alone; `tests/engine-*.test.ts` load
    the plugin against the engine's test kit, with a mocked clock and mocked
    engine events.
- `.claude-plugin/marketplace.json`: the marketplace listing.

## Terms

- **Helper**: an agent in `$.agent.list()`.
- **Ping**: one model call of this plugin that reads a helper's cached prefix:
  `$.model.complete` with `from` naming the helper (A ping's life). It is not
  an agent, and no agent list shows it. In 0.1.x a ping was a fork of the
  helper.
- **A ping's id**: `<helper id>@<launchAt>`, for example `a1b2@1766300000000`.
  The core makes it at the launch, new among the observations of the
  calibration (Edge cases, "Pings and helpers"). It is opaque: nothing reads
  its parts.
- **A ping's start** (`requestAt`): the wiring's clock, read just before the
  call.
- **Generation**: one request of a helper, named by that request's start,
  `lastRequest.at`. A helper's next request starts a new generation. A ping
  does not change its helper's `lastRequest`.
- **Base**: the moment the helper's cache lifetime counts from. At the start
  of a generation it is the generation's `lastRequest.at`. After a ping that
  renewed the prefix, or a part of it that is worth more pings, it is that
  ping's start (A ping's outcome).
- **Prefix**: the helper's cached context, measured from a ping's own usage
  as `cache_read_input_tokens + cache_creation_input_tokens + input_tokens`.
- **Weighted tokens**: tokens priced in units of one uncached input token:
  input 1, a cache write 1.25, a cache read at the model's read price, output
  5. These are the ratios of the published price list. The read price is 0.025
  for Fable and Mythos 5.1 and 5.2 (an id that contains `fable-5-1`,
  `fable-5-2`, `mythos-5-1` or `mythos-5-2`), 0.05 for Opus and Sonnet 5.5 and
  5.6 (`opus-5-5`, `opus-5-6`, `sonnet-5-5` or `sonnet-5-6`), and 0.1 for any
  other model. A digit right after the version is the start of a date, so
  `claude-fable-5-20260609` is not 5.2. A ping's usage does not split its write
  by cache lifetime, so each write is priced as a five-minute write. A ping's
  cost takes the read price of its result's `model`, or of the helper's model
  when the result has none.

## Constants

The core takes them as a `Config` object. The wiring passes `DEFAULT_CONFIG`.

| Name | Value | Meaning |
|---|---|---|
| `tickMs` | 5000 | how often the wiring reads the agent list |
| `ttlMs` | 300000 | the five-minute cache lifetime |
| `pingAfterStartMs` | 270000 | the first ping time, counted from the base |
| `pingAfterMinMs` | 150000 | the earliest the ping time may move to |
| `missStepMs` | 15000 | how far a confirmed miss moves the ping time earlier |
| `safetyMs` | 5000 | the room kept before the cache expires |
| `defaultDelayMs` | 10000 | the launch delay assumed before any is measured |
| `lateToleranceMs` | 5000 | how close to expiry a ping may start and still count as in time |
| `jumpMs` | 30000 | a timer that runs later than this is a clock jump, not a late timer |
| `samples` | 20 | how many recent delays and timer latenesses calibration keeps |
| `maxInFlight` | 3 | pings in flight at once, across all helpers |
| `deadlineMs` | 60000 | a ping that has not settled this long after its launch has failed; also the `timeoutMs` of the call |
| `backoffBaseMs` | 30000 | the first back-off after a failure |
| `backoffMaxMs` | 600000 | the longest back-off |
| `maxUnsharedPings` | 2 | pings in a row of one agent type in one project that read nothing in time (less than a tenth of the prefix; Calibration, "Unshared agent types"), after which that type gets no pings in that project; also how many of an entry's latest observations are kept |
| `unsharedForgetMs` | 2592000000 | how long an unshared observation is kept after its time (30 days) |

## The Claude Code version

The plugin runs on Claude Code 2.1.339 or later (`MIN_VERSION`). At
`session.start`, before any other engine call, the wiring reads
`$.session.version()`. On an older version, on one that it cannot read, or when
the read fails or does not exist, the plugin does nothing in that session: no
timer, no call, no status, no log, and no write to `$.state` or `$.store`. It
shows one toast that names the version it needs. Edge cases, "The version",
says how a version is read and when the toast shows.

## Eligibility

On each tick, a helper is eligible when all of these hold:

1. Its status is `running` or `waiting`.
2. It has a `lastRequest`, and `lastRequest.cacheTtl` is `"5m"`. A missing
   `cacheTtl` and `"1h"` are not eligible.
3. Its agent type (`AgentView.type`) is not marked unshared for the
   session's project in the calibration (Calibration, "Unshared agent
   types"). A helper with no known type, or a session with no known project,
   is not held by this rule.

A helper that is not eligible gets no ping. Rules 1 and 2 are silent: such a
helper is not waiting in a way the plugin covers. Rule 3 logs one `stop` line
per generation, with reason `unshared`. Nothing else about a helper matters:
the tools of its agent type, its effort and the agents above it change
nothing.

An ended helper (`completed`, `failed`, `killed`), or one gone from the list,
has its state dropped. An `idle` helper keeps its state, but is not eligible.

## Generations

For each helper in the list with a `lastRequest`, at each tick:

- No state yet: create it. Generation and base are `lastRequest.at`.
- `lastRequest.at` equals the current generation: nothing changes.
- Otherwise a new generation starts: generation and base become the new
  `lastRequest.at`; the spend, the ping count, the prefix, the generation's
  mark, the warm flag and the logged reasons reset. A ping of the old
  generation still in flight is **superseded**: it runs to its end and is
  logged, and its result changes no state of the helper's generation (base,
  warm flag, spend, mark). Its delay, a confirmed miss and a failure still feed
  calibration and the back-off, and a `reused` outcome still adds its agent
  type's `zero: false` observation (Calibration, "Unshared agent types"). A
  superseded ping that is refused only frees its slot (Edge cases, "Refused
  pings").

## The ping time

For an eligible helper with no ping in flight and no mark this generation:

- `due = base + pingAfterMs` (calibration's current value).
- `latest = base + ttlMs - safetyMs - worstDelayMs`, where `worstDelayMs` is
  the largest recent measured delay, or `defaultDelayMs` before any.
- `now < due`: wait.
- `due <= now <= latest`: the ping is due.
- `now > latest`: the cache is cold, or too close to cold for a ping to
  start in time. Mark the generation `cold` and log a `stop` line. This
  covers a late timer, a wake from sleep, a plugin loaded in the middle of a
  wait, a ping that could not get a slot in time, and a ping that Claude Code
  refused until it was too late.

Due pings launch while fewer than `maxInFlight` pings are in flight. The
helpers that were not refused in their current generation come first, then
those that were (A ping's life, "Refused"), so that a refused helper never
keeps a slot from another one. Within each of the two groups they launch in
order of `latest`, nearest first. A due ping that gets no slot waits for the
next tick, and logs one `skip` line with reason `no-slot`. During a back-off
no ping launches, and a due ping logs one `skip` line with reason `backoff`.

**The give-up point.** When a ping is due, and a ping of this generation
has measured the prefix, a helper whose spend this generation is at least
`(1.25 - readPrice(model)) * prefix` weighted tokens gets no more pings this
generation: mark it `exhausted` and log a `stop` line instead of launching.
The first ping of a generation is never held by this rule. The read price
here is that of the helper's model, whatever model a ping's result names.

**Order within a tick.** At the first tick that a copy of the plugin runs, the
pings that the state has in flight are closed before anything else (State and
reloads). Then, at every tick, first the tick's lateness is recorded, then the
observations expire and the lines about marked types are logged, then the
deadlines of pings in flight are checked, then each helper's generation,
eligibility and marks, then the due pings launch. Helpers are taken in
ascending order of id, and due pings of one group with the same `latest`
launch in that order too, so the same input always gives the same output. The
tick's log lines come in the same order: the closed pings, the `calibrate`
lines, the deadlines, then the helpers' `stop` and `skip` lines by helper id.

## Calibration

The ping time starts at `pingAfterStartMs`. It only moves earlier, never
later, and never below `pingAfterMinMs`. It is stored across sessions, in
`$.store` under the key `calibration-from`. What 0.1.x learned from its forks,
under the key `calibration`, does not count: the plugin never reads, writes or
deletes that key.

- **Delay.** Each ping's delay is its start minus its launch time, recorded
  when its result shows that it ran. A failed ping and a refused one give no
  delay. Each tick's lateness is how much later than `tickMs` after the
  previous tick it ran; a lateness above `jumpMs` is a clock jump and is not
  recorded. The last `samples` of each are kept. After each new sample:
  `bound = ttlMs - safetyMs - worstDelayMs - tickMs - worstLatenessMs`. If
  `pingAfterMs > bound`, set `pingAfterMs = max(bound, pingAfterMinMs)` and
  log a `calibrate` line with reason `delay`.
- **Confirmed miss.** A ping whose outcome is `rewritten` and whose start is
  later than `base + ttlMs - lateToleranceMs` is a confirmed late ping: set
  `pingAfterMs = max(pingAfterMs - missStepMs, pingAfterMinMs)` and log a
  `calibrate` line with reason `miss`.
- **Unshared agent types.** A ping reads its helper's cache, whatever the
  tools of the helper's agent type. This rule is the guard for a type where
  that turns out not to hold: pings that ran in time and read nothing keep
  nothing warm, and each one pays for the whole prefix. What the pings show is
  kept per project and agent type: two projects can define different agents
  under one name, and the results of one must not stop the pings of the other.
  - **The project** is the session's project root, as `$.session.root()`
    gives it (an absolute path, kept as given). The wiring reads it at each
    tick, since `/cd` or a worktree move can change it during a session (a
    shell `cd` does not); a failed read keeps the project the core has. The
    core keeps the latest one (`CoreState.project`). Until a read succeeds
    the core has no project: rule 3 holds no helper, and no ping adds an
    observation.
  - Each project and agent type that a ping has judged has one entry,
    `{ project, type, seen }`: its latest observations, at most
    `maxUnsharedPings` of them. An observation is the result of one ping
    that ran, `{ id, at, zero }`: the ping's id, the time of its result (the
    `at` that `pingSettled` gets), and whether it read nothing (by the rule
    below). A ping keeps its helper's agent type and the core's project from
    its launch (`PingState.type`, `PingState.project`), and its observation
    goes to the entry of that project and type.
  - The core also keeps, for each helper, the project it had when it first
    saw the helper (`HelperState.project`, kept across the helper's
    generations), and a ping keeps that one too (`PingState.helperProject`).
    A ping adds an observation only when that project is the ping's own: a
    helper started before a change of project can run the other project's
    agent definition under the same name, so its pings say nothing about the
    project the session is in now. A helper first seen while the core had no
    project adds none. The core first sees a helper at the first tick that
    lists it (not ended), with or without a request. A helper listed before
    its first request has no state yet, so the core keeps the project of that
    first sighting apart (`CoreState.firstSeen`, by helper id; `null` when the
    core had no project), and the helper's first generation takes it from
    there. An entry of `firstSeen` is dropped when its helper gets its state,
    and by the rule that drops a helper's state (the helper ended or left the
    list). A resumed `firstSeen` that is not an object counts as empty, and
    an entry that is neither a string nor `null` counts as missing.
    A copy of the plugin cannot know where the helpers listed at its own
    first tick started. A copy that resumed a saved state (a reload) can
    have lost a first sighting: the copy it replaced can have recorded one
    at a tick whose `$.state` write was refused, and a replaced copy writes
    no core state (Edge cases). A copy that starts afresh in a running session
    takes over helpers whose first sighting it never had: after a reload
    that finds a state of the old session id (after `/clear` or an
    in-process resume, before the old copy took the new id) or no state
    (the host reset the session's state), and when the plugin is enabled
    while helpers run. So at the first tick that a copy runs (`firstTick`
    in the tick's input), whatever started the copy, a helper that the core
    first sees there is recorded with no project (`null`), as one first
    seen while the core had no project. At a session's start this concerns
    only a helper listed at the copy's first tick: the first run of its
    `tickMs` timer that reaches the core's tick. A run that the wiring ends
    before the core's tick (a failed read, for example) does not count.
  - A ping of the current generation whose agent type and project are known,
    whose outcome is `rewritten` but not a confirmed miss, and whose usage
    reads less than a tenth of its prefix (`R < 0.1 * P`; in integers
    `10 * R < P`), counts as reading nothing: it adds an observation with
    `zero: true` (the field keeps its name). The line is the same tenth
    that marks a large write (A ping's outcome). A ping that shares its
    helper's cache reads nearly all of its prefix in time, far above the
    line; a ping that shares none can still read a small head that another
    request left in the cache. In the rules of unshared agent types, a
    ping or an observation that "read nothing" is one that counts as
    reading nothing by this rule, and a zero-read ping is such a ping.
  - A `reused` ping of a known agent type and project adds an observation
    with `zero: false`: a ping of any generation, also one whose helper has
    left the list. A `reused` ping shows that the type shares the cache,
    whatever became of its helper; a zero-read ping counts only in the
    current generation, since outside it its cause is less clear.
  - No other outcome adds an observation, and a failed or a refused ping
    adds none. An observation whose `id` the entry already holds changes
    nothing: one result counts once, however many ways it reaches the core.
  - An entry keeps its latest `maxUnsharedPings` observations in the order
    of their `at`, ties broken by `id`; an older one is dropped. "In a row"
    is this order, the one every session shares.
  - A type is marked for a project while the entry of that project and type
    holds `maxUnsharedPings` observations and each of them read nothing. The
    mark is derived from the observations, never stored, so a later
    `zero: false` observation, learned in any order and in any session, ends
    it.
  - **The log lines follow this session's pinging.** At each tick, after
    the expiry below, the core compares the types marked for its project
    with the types marked at its last tick (`CoreState.unsharedMarked`, in
    name order). For each type newly marked (the session stops pinging it),
    it logs a `calibrate` line with reason `unshared`; for each type no
    longer marked (the session pings it again), a `calibrate` line with
    reason `unshared-end`. Each line names the type (`agentType`), its `at`
    is the tick's time, and, as the ping time does not change, its
    `pingAfterMs` and `fromMs` are both the ping time in force. The lines
    come in the order of the types' names. Then `unsharedMarked` becomes the
    types marked now. The cause does not matter: this session's results,
    observations merged from the store, expiry, or a change of project. A
    mark that forms and ends between two ticks logs nothing, and no line is
    logged when a result reaches the core. A new session's core starts with
    no type marked, so its first tick with a project logs a line for each
    type already marked for that project; so does the first tick after the
    session id changes within one process (Edge cases). A reload resumes
    `unsharedMarked` with the state, so no line repeats; a resumed
    `unsharedMarked` that is not a list of strings counts as empty.
  - An observation more than `unsharedForgetMs` before the tick's time is
    dropped at that tick, and an entry left with none is dropped. A marked
    type gets no pings, so it is tried again `unsharedForgetMs` after the
    older of its zero-read observations.
  - The entries are kept in the calibration, so they last across sessions,
    and the sessions that share the store merge them with `mergeUnshared`
    (the wiring's calibration lines): per project and type, the union of
    the two entries' observations by `id`, of which the latest
    `maxUnsharedPings` are kept. The entries of other projects stay in the
    store and in the core's calibration as the merges leave them, and expire
    by the same rule; only the entries of the core's project act on its
    pings and its lines. Expired observations are dropped one by one before
    the union, never a whole entry by its latest observation, so at one
    `now` the merge is commutative, associative and idempotent: the order in
    which sessions learn results and merge them does not change the answer.

## A ping's life

1. **Launch.** The core's tick returns a `Launch`: the ping's id and its
   helper's id. From then on the ping is in flight. The wiring saves the state
   first, and makes the call only when that write landed.
2. **The call.** The wiring reads its clock (the ping's start) and calls

       $.model.complete({
         from: { agentId: <the helper's id> },
         prompt: PING_PROMPT,
         maxTokens: 1,
         timeoutMs: <deadlineMs>,
       })

   It is the same call for every agent type. It names no `model`, `effort`,
   `system` or `tools`. It is one request, and a reply of one token has no room
   for a tool call. The plugin never calls `$.agent.spawn`: no agent starts, so
   neither the helper nor its parent gets a notice.
3. **The result.** The core's `readResult` reads what the call resolved with:

   | The call | The ping |
   |---|---|
   | resolves with `isAnswered: true`, or with reason `empty-reply` | It ran. Its usage gives its outcome (A ping's outcome). |
   | resolves with reason `api-error` | `failed`, reason `api-error` |
   | resolves with reason `aborted` | `failed`, reason `timeout` |
   | resolves in any other way | `failed`, reason `other` |
   | throws | Refused (4) |
   | has not settled `deadlineMs` after the launch | `failed`, reason `deadline`, at the next tick (5) |

   The wiring passes the result to `pingSettled`, with the ping's id, its start
   and the time now. A result ends the ping: it frees its slot at once.
4. **Refused.** Claude Code refuses some calls: the call throws, and nothing is
   sent. It does so, for example, when 16 or more other agents answered since
   the helper did, and when the plugin was loaded after the helper's last
   request. The wiring passes it to `pingRefused`. A refused ping frees its slot
   at once and adds nothing: no spend, no ping count, no calibration sample, no
   back-off and no observation about its agent type. It writes no `ping` line.
   The plugin logs one `skip` line with reason `refused` per helper and
   generation. The helper stays due, so the next tick tries again, after the
   helpers that were not refused (The ping time). Once it is too late for a
   ping, the generation gets its `cold` stop.
5. **The deadline.** A ping is in flight from its launch until its call settles.
   One that has not settled `deadlineMs` after its launch has failed with
   reason `deadline` at the next tick, and frees its slot. A result or a
   refusal that comes later changes nothing and logs nothing.

## A ping's outcome

From the usage of a ping that ran (`R` read, `W` written, `I` uncached input,
`P = R + W + I`):

| Outcome | When |
|---|---|
| `reused` | `R >= 0.9 * P` |
| `rewritten` | not reused, and `W >= 0.5 * P` |
| `uncached` | `R + W == 0` |
| `partly` | any other usage |

A ping that did not run has the outcome `failed`, with a reason: `api-error`,
`timeout`, `other`, `deadline` or `reload`.

What each does, for a ping of the current generation:

- `reused`: the base becomes the ping's start, and the helper is warm until
  `base + ttlMs`, or until a later ping moves the base for a part of the
  prefix only (below). The back-off resets.
- `rewritten` that is a confirmed miss (Calibration): move the ping time.
  The ping wrote the prefix again, so the base becomes its start.
- Any other `rewritten` or `partly` with `W >= 0.1 * P`: a large write with
  no known cause. Mark the generation `suspended`, log a `stop` line. A
  `rewritten` one that read less than a tenth of its prefix
  (`R < 0.1 * P`) also counts toward the unshared mark of its agent type in
  its project (Calibration).
- `partly` with `W == 0`: the ping renewed the part that it read, and nothing
  else. A ping of a helper that waits for a tool call in the foreground does
  not read the helper's last message, so it is such a ping when that message
  is more than a tenth of the prefix. The part is worth `(1.25 - p) * R`
  weighted tokens to the helper's next request: a cache write (1.25) less a
  cache read (`p`, the read price of the helper's model, whatever model the
  ping's result names). Compare the generation's spend, with this ping's cost
  in it, to that:
  - The spend is less: the base becomes the ping's start, with no mark and no
    `stop` line, so the next ping comes at its time. The helper is not warm,
    also after a `reused` ping of the same generation, since its last message
    expires.
  - The spend is at least that much: mark the generation `suspended`, log a
    `stop` line, with no change to the base or to the warm flag. A helper on
    its first request ends here after one ping when its one message is much
    larger than its system prompt and its tools.
- `uncached`, or `partly` with a smaller write that is not 0: no change to the
  base.
- `failed`: start or double the back-off, with no change to the base. A ping
  closed by a reload (reason `reload`) starts no back-off.

The weighted cost of every ping that ran is added to its generation's spend,
whatever its outcome. A failed ping adds no cost. A superseded ping's cost is
logged, and added to nothing.

## The status line

N is the number of eligible helpers whose current generation had a `reused`
ping, with no later ping that moved the base for a part of the prefix only, and
whose `base + ttlMs` is still ahead. With N above 0, the wiring appends ` ♨️N`
to the end of the status line, through a `ui.render` hook on the `StatusLine`
component. With N at 0 it appends nothing.

The engine keeps a drawing until its props change or a plugin asks for a new
one. So at each tick, and when a ping's call settles, the wiring compares N with
the one in the last drawing, or in the one that it asked for since. When they
differ, it calls `$.ui.invalidate('ui.render')`, once for that N. So in an idle
session the mark comes with the ping's result, and goes at the first tick after
the helper is done or its time has run out. A call that fails is ignored.

## The log

One JSON object per line, in `<plugin data folder>/logs/<session id>.jsonl`:
the folder is `CLAUDE_PLUGIN_DATA` from `$.process.hookEnv()`. Names and
numbers only: never the text of a message, a prompt, a reply, a tool's input
or an error. A file keeps its last 5000 lines. Where the engine offers
`$.fs.remove`, files older than 30 days are removed at session start. The
first failed write in a session shows a toast; the plugin keeps working.

Each line is a `LogRecord`:

| Field | In | Meaning |
|---|---|---|
| `v` | all | `1` |
| `at` | all | epoch milliseconds |
| `event` | all | `ping`, `stop`, `skip` or `calibrate` |
| `session` | all | the session id |
| `helper` | all but `calibrate` | the helper's agent id |
| `gen` | all but `calibrate` | the generation (`lastRequest.at`) |
| `model`, `ttl` | all but `calibrate` | the helper's model and cache lifetime (on a `ping` line, as they were when the ping launched) |
| `ping` | `ping` | the ping's id |
| `launchAt` | `ping` | the launch time |
| `requestAt`, `delayMs` | `ping`, when the call resolved in time | the ping's start, and its start minus its launch time |
| `latenessMs` | `ping` | the tick's lateness at launch |
| `read`, `write`, `input`, `output` | `ping`, when it ran | the result's token counts |
| `cost` | `ping`, when it ran | weighted tokens |
| `prefix` | `ping`, when it ran | `P` |
| `spent` | `ping`, `stop` | the generation's spend so far (on a `ping` line, only while the ping's generation is its helper's current one) |
| `outcome` | `ping` | the outcome |
| `superseded` | `ping` | `true` for a ping of an older generation |
| `reason` | `stop`, `skip`, `calibrate`, failed `ping` | a fixed code (below) |
| `pendingTool`, `pendingTimeoutMs`, `pendingBackground` | `ping`, `stop`, `skip` | the helper's tool call in progress (for a `ping` line, a `suspended` stop and a `refused` skip, when the ping launched): its name, its time limit, its background flag |
| `pingAfterMs` | `ping`, `calibrate` | the ping time in force; for `calibrate`, the new value |
| `fromMs` | `calibrate` | the old ping time |
| `agentType` | `calibrate` with reason `unshared` or `unshared-end` | the agent type that the session stops pinging (`unshared`) or pings again (`unshared-end`) |

Reason codes: `cold`, `exhausted`, `suspended`, `unshared` (stops); `no-slot`,
`backoff`, `refused` (skips); `miss`, `delay`, `unshared`, `unshared-end`
(calibrate); `api-error`, `timeout`, `other`, `deadline`, `reload` (failed
pings).

A `stop` or `skip` line is written once per helper, generation and reason. A
`ping` line is written once per ping that was not refused, when its outcome is
known: at its result, at its deadline, or when a reload closes it.

For the `pending` fields, a hook on `tool.call` notes each agent's tool calls
while they run: a call's name, and for Bash its time limit and its background
flag. The hook only watches: it passes every call on unchanged, and its result
too.

## State and reloads

The core's whole state (`CoreState`, with `v` 2) is plain JSON. The wiring keeps
it in `$.state` after each change, under the key `core`, so a reload of the
plugin resumes the same generations, spend and back-off. The calibration
(`Calibration`) is also kept in `$.store`, across sessions. A state from
another session id, or with another `v`, is not resumed. The plugin does not
read or write the key `held` in `$.state`, which 0.1.x used. Nothing else
survives a reload. At the first tick that a copy runs, resumed or fresh, the
wiring passes `firstTick` to the core's tick (Calibration, "Unshared agent
types").

**A reload while a ping runs.** The result of a call goes to the copy that made
it, so the new copy cannot learn what became of a ping that the state has in
flight. Before its first tick decides anything, it closes each such ping:
`failed`, reason `reload`, with no back-off and no change to the base. A helper
that is still in time is then due again, and can launch on the same tick; one
that is not gets its `cold` stop. If the old copy still gets the result, it
changes nothing and logs nothing: the old copy's write of `$.state` is refused
(Edge cases, "The wiring").

## Edge cases

Rulings on cases the sections above leave open. Each is part of the
specification.

**Time and calibration**

- A tick's lateness is `now - lastTickAt - tickMs`, and 0 when that is
  negative (a tick that came early, or a clock that went back). The first
  tick of a state has lateness 0 and records no sample. A lateness above
  `jumpMs` is not recorded as a sample, but a `ping` line launched on that
  tick still carries it as `latenessMs`.
- With no delay sample, the calibration bound uses `defaultDelayMs` as
  `worstDelayMs`, as `latest` does. With no lateness sample,
  `worstLatenessMs` is 0.
- When one result gives both a delay sample and a confirmed miss, the delay
  rule applies first, then the miss. Each change of the ping time logs
  its own `calibrate` line; a rule that changes nothing logs none.
- A ping is past its deadline when `now >= launchAt + deadlineMs`.
- A back-off ends at `backoffUntil`: a launch at exactly that time is
  allowed. A tick in which one or more deadlines failed starts or doubles the
  back-off once. A `reused` ping clears both `backoffMs` and `backoffUntil`.
- A delay below 0 (a clock that went back) is recorded as 0.

**Results**

- `readResult` checks in this order. A result that is not an object is `other`.
  With `isAnswered: true`, or with reason `empty-reply`, the ping ran when the
  `usage` is well formed: an object whose four counts (`input_tokens`,
  `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`)
  are each a finite number, not below 0. With a `usage` that is missing or not
  well formed no outcome can be given, so the ping failed with reason `other`.
  Then reason `api-error` is `api-error`, reason `aborted` is `timeout`, and
  anything else is `other`.
- `readResult` keeps the four counts and the `model` of a ping that ran, and
  nothing else of the result. So the reply's text reaches no log line, no value
  in `$.state` and no value in `$.store`; neither does the ping's prompt.
- A result's `model` that is not a string, or is empty, counts as none: the
  helper's model at the launch (`PingState.model`) prices the ping, and with
  neither the read price is 0.1. The `model` of the `ping` line stays the
  helper's.
- A failed ping's usage is not read, also when it has counts: the ping adds no
  cost, and its line has no token counts, no `cost` and no `prefix`.
- `classify` checks `R + W == 0` first: usage with nothing read or written
  is `uncached`, also when `P` is 0.
- The unshared line compares integers, `10 * R < P`: a `rewritten` ping
  that read exactly a tenth of its prefix (`10 * R == P`) does not count as
  reading nothing.
- A `ping` line's `spent` includes that ping's own cost. A superseded ping's
  line carries its own generation as `gen`.

**The deadline**

- A result or a refusal at or after the ping's deadline (`at >= launchAt +
  deadlineMs`) is ignored, as if it never came, also when no tick has checked
  the deadline yet: the tick logs `deadline`, no delay sample is recorded, no
  usage is counted, and no `refused` line is written.
- The call's own time limit (`timeoutMs`) starts at the ping's start, never
  before the launch. So an abort at that limit comes at or after the deadline,
  and the ping's reason is `deadline`. The reason `timeout` is for an abort
  that comes earlier.
- The core learns a ping's start only with its result. The line of a ping that
  reached its deadline has `launchAt`, and neither `requestAt` nor `delayMs`.
- A result or a refusal of a ping that is not in flight (its id is not in
  `CoreState.pings`) changes nothing and logs nothing.

**Refused pings**

- The launch counts the ping in its generation's ping count, and the refusal
  takes it out again. The count never goes below 0: a helper that left the list
  and came back has a new state, which did not count the ping.
- A helper counts as refused in its current generation while its logged
  reasons (`HelperState.logged`) hold `refused`. No other field says so. A new
  generation resets it.
- The order of due pings has three keys: refused in this generation or not (not
  refused first), then `latest`, then the helper's id. A refused helper that
  gets no slot logs `no-slot`, and one that is due during a back-off logs
  `backoff`, as any other helper does.
- The refusal of a superseded ping frees the slot and does nothing else: it
  logs nothing, and the helper does not count as refused in its new
  generation. The same holds for the refusal of a ping whose helper has ended
  or left the list.

**Order of the checks for a due ping**

For a helper whose ping is due: first the give-up point (an `exhausted`
stop), then the back-off (a `backoff` skip), then a slot (a `no-slot` skip).
Only the first that applies is logged on that tick.

**Pings and helpers**

- A helper has at most one ping in flight, a superseded one included, and its
  next ping launches at a later tick. A clock that went back can bring the
  same time again. So `launchAt` is the tick's time, or, when an observation in
  the calibration (of any project and type) holds the id that this time gives,
  the first later millisecond whose id none holds, so that each result counts
  once. After a clock went back, an id can come again when the earlier ping
  left no observation.
- A ping whose helper ended or left the list runs to its result or its
  deadline. Its result changes no helper state; calibration and the back-off
  still learn from it.
- A helper with a ping in flight is not checked for `due` or `cold` until
  the ping settles or reaches its deadline.
- `warmCount` counts a helper whose row is `running` or `waiting`, whose
  agent type is not marked for the project (rule 3), whose current generation
  is warm (The status line), whose `base + ttlMs` is ahead, and whose row's
  `lastRequest.at` is its current generation. A row that shows a generation no
  tick has seen yet is not counted.
- A `ping` line's pending tool is the helper's tool call in progress when
  the ping launched, kept in `PingState.pendingTool`.
- Ids are any strings. The core keeps only own properties of its records, so
  an id such as `__proto__` or `constructor` works like any other.
- A row with no string `id` is skipped. A `lastRequest` with no finite `at`
  reads as no request (rule 2, silent).
- A ping keeps the helper's `model` and `ttl` from its launch
  (`PingState.model`, `PingState.ttl`); its `ping` line carries those.

**A reload**

- The closing comes before the deadlines, so a ping that is past its deadline
  at the first tick is closed with reason `reload`, and starts no back-off. A
  back-off that was running goes on.
- The closing also comes before the generations. A closed ping's line says
  `superseded`, and has no `spent`, when the state already holds a newer
  generation of its helper. A newer request that no tick has seen yet does not
  count: the new generation starts later in the same tick.
- The line of a closed ping has the tick's time as `at`, and the fields that
  the state holds: `ping`, `launchAt`, `latenessMs`, `model`, `ttl`, the pending
  tool, and the ping time in force. It has no `requestAt`, no `delayMs`, no
  token counts, no `cost` and no `prefix`. Pings are closed in ascending order
  of helper id.
- The closed ping stays in its generation's ping count: the request may have
  run.
- `firstTick` belongs to the copy, not to the session's start. When
  `session.start` comes again in the same copy, the calls of this copy can still
  settle, so the pings in flight are not closed.

**The version**

- The wiring gives `isSupported` the `version` of the answer. `base` is not
  read: it is derived from `version`, and is absent when `version` is not
  spelled as a release.
- A version is read as three whole numbers joined by dots at the start of the
  string, followed by the end of the string or by a character that is not a
  letter, a digit, an underscore or a dot. The rest is ignored, so
  `2.1.340-dev` and `2.1.340-dev.20260920.t101500.sha1a2b3c4` count as 2.1.340,
  and `2.1.339-dev` counts as 2.1.339, which is new enough. The numbers are
  compared one after the other, as numbers.
- Anything else cannot be read: an answer that is not an object, a `version`
  that is absent or not a string, a string that does not start in that way.
- The toast shows once per copy of the plugin. A `session.start` that comes
  again in the same copy reads the version again, and shows no second toast. A
  copy that has read a version that is new enough does not read it again: the
  version of a running process does not change.
- In a session that is too old, the hooks on `session.start`, `session.end`,
  `tool.call` and the status line pass everything on unchanged, and the plugin
  makes no engine call but the version's read and the toast. A toast that fails
  is ignored.

**The wiring**

- The calibration is kept in `$.store` under the key `calibration-from`, as a
  plain `Calibration` object, written after each change to it.
- A state in `$.state` that is not resumed (another session id, another `v`, or
  not a core state at all) is written over at the start: the session starts
  from `initialState`, with the stored calibration.
- A core state is one that matches the type contract: `helpers` and `pings` are
  objects, not arrays, each of their entries is a `HelperState` or a
  `PingState` that stands under its own `id`, and the state's own fields are
  those of `CoreState`. A required field is there and has its type. An optional
  field has its type, or is absent or `undefined`. A number is finite. A field
  that the contract does not name is ignored, and a value of the right type is
  not judged. A malformed `firstSeen`, `unsharedMarked` or
  `calibration.unshared` does not stop a state from being resumed: each has its
  own rule (Calibration, "Unshared agent types").
- The session id can change within one process: after `/clear`, and after an
  in-process resume, `session.end` fires with the old id and no
  `session.start` follows. The wiring then keeps its core state and its pings in
  flight; it sets the state's `session` to the new id
  (`$.session.id()`), clears the state's `unsharedMarked` (so the next tick
  logs, in the new id's file, a line for each type marked for the project:
  Calibration, "Unshared agent types"), writes later log lines to the new
  id's file, reads the version of `$.state` again, and saves the state on that version (the host
  may have reset the session's state at the change). The wiring also compares
  `$.session.id()` with the state's `session` at each tick and does the same
  on a difference.
- The wiring passes a result or a refusal to the core only when its launch is
  the latest one with its id; the core takes it when it still holds that id.
  So a ping that runs while the session id changes counts, and its line
  goes to the log of the id that the state has then: between the `session.end`
  and the next tick, the wiring reads the session id again before it passes a
  result on.
- When `session.start` comes again in the same copy, the wiring first waits for
  its own writes of `$.state` that are under way, then starts as at the first
  time. With the same session id it resumes the state it wrote, with the pings
  in flight, and their results count. With another id the state is not resumed,
  so the core does not hold those pings, and their results are ignored. A
  result that comes while the start runs waits for its end, and a tick that
  began before the start changes nothing.
- Each row's agent type (`AgentInfo.type`) is passed to the core as
  `AgentView.type`.
- A log file that cannot be read counts as empty. A write keeps the file's
  last 5000 lines.
- The engine's source scan refuses a module that passes `$` to a function
  made inside `register`: functions that take `$` are declared at the top of
  the module.
- Work that the wiring starts and does not await (a tick's calls, the tick
  itself, the cleanup of old logs) catches the failure of each engine call in
  it: a call refused or failed there, as when an old copy runs on after a
  reload and the engine refuses its calls, ends that work quietly and leaves no
  rejection unhandled.
- Only a throw of `$.model.complete` itself is a refusal. When the clock does
  not answer just before the call, the wiring makes no call; when it does not
  answer after it, the result is lost. In both cases the ping fails at its
  deadline. So does a ping whose launch the wiring could not save: when that
  write of `$.state` does not land, the wiring makes no call.
- The wiring writes `$.state` only with a conditional write on the version it
  last read or wrote, so an old copy of the plugin still settling after a
  reload cannot write over the new copy's state. A new copy writes the state at
  its start, on the version it read, so that this holds from then on. A refused
  write is not retried by the old copy.
- After a refused write the copy reads the state again. When no core state
  stands (the host cleared the session's state), it saves its state again.
  Otherwise another copy holds the state, and this copy is replaced: from
  then on it writes no log line, no core state and no calibration to the
  store, makes no ping and does not tick.
- What a tick, a result or a refusal changed is saved in this order: the
  core's state to `$.state`, then the calibration to `$.store`, then the lines
  to the log. A copy learns that it is replaced at the first of these, so it
  writes neither the calibration nor a line for that change.
- The stored calibration never moves later. Before each write of the
  calibration, the wiring reads the stored one and writes the session's
  calibration with the earlier of the two ping times, and the unshared
  entries merged by the core's `mergeUnshared`. The samples written are the
  session's own. It writes when the session's calibration changed since its
  last write, and also when the stored ping time or the stored unshared
  entries differ from those it would write, so an entry that another
  session's stale write took out of the store is put back at the next save
  (each tick saves). When the stored calibration cannot be read, nothing is
  written: the next save tries again. A running session does not adopt
  another session's ping time: the next session starts from the stored one.
- The wiring merges the stored unshared entries into the session's own with
  `mergeUnshared` at two places only: at session start, and at each tick
  before the core's tick. The tick reads the session's project root
  (`$.session.root()`) right after the agent list, then the store. It passes
  the project to the core's tick (`project`); a failed read passes none, and
  the core keeps the project it has. So a mark another session learned reaches
  this session's eligibility within one tick. No other path reads the store: taking a
  result into the core commutes with the merge. A failed read changes
  nothing. At session start, the stored entries reach the core only through
  `mergeUnshared`, so a malformed stored entry or list is dropped, never
  used. A result that reaches the core before the first tick has merged a list
  resumed with the state (after a failed read at session start) reads that
  list with `mergeUnshared`'s checks, but without its expiry, cut or order:
  a malformed entry or observation is left out, and a list that is not an
  array counts as empty, so a malformed resumed list loses no result. The
  status line reads the list in the same way, so it hides no warm helper.

## The frozen interface

`agent-keepalive/hooks/core/index.ts` exports the types and functions below.
Their signatures do not change without a revision of this file. Each function
returns a new state and leaves its input unchanged.

- `DEFAULT_CONFIG: Config`, `PING_PROMPT: string`, `MIN_VERSION: string`
  (`2.1.339`).
- `isSupported(version: unknown) -> boolean`: whether a version is
  `MIN_VERSION` or later (Edge cases, "The version").
- `initialState(session, calibration?, config?) -> CoreState`.
- `tick(state, { now, agents, config, project, firstTick }) -> { state, launches, logs }`:
  the closing of pings after a reload, generations, eligibility, marks,
  deadlines, the ping time, launches, the unshared lines. `project` is the
  session's project root, or undefined when the wiring could not read it (the
  core then keeps the one it has). `firstTick` is true at the first tick that a
  copy of the wiring runs (resumed or fresh), and absent otherwise. `agents`
  carries, per agent, what the wiring knows of its tool call in progress.
- `readResult(result: unknown) -> PingResult`: what a call that resolved says
  of its ping (Edge cases, "Results"). It never throws.
- `pingSettled(state, { id, result, requestAt, at, config }) -> { state, logs }`:
  a call that resolved. `result` is a `PingResult`, `requestAt` the ping's
  start, `at` the time now.
- `pingRefused(state, { id, at, config }) -> { state, logs }`: a call that
  threw.
- `warmCount(state, { now, agents, config }) -> number`: N of the status line.
- `classify(usage) -> Outcome`, `readPrice(model) -> number`,
  `weightedCost(usage, model) -> number`: helpers the rules above use. A
  `model` that is undefined has the read price of any other model, 0.1.
- `mergeUnshared(own, other, { now, config }) -> UnsharedEntry[]`: the merge
  of two lists of unshared entries (Calibration, "Unshared agent types").
  Per project and type, it takes the union of both lists' observations by `id`, and
  keeps the latest `maxUnsharedPings` by (`at`, `id`). It drops a malformed
  observation (an `id` that is not a non-empty string, an `at` that is not a
  finite number, a `zero` that is not a boolean), a malformed entry (a
  `project` or a `type` that is not a string, a `seen` that is not an array), each
  observation more than `unsharedForgetMs` before `now` (before the union),
  and an entry left with no observation. Either list may be missing; a list that
  is not an array counts as missing. It returns the entries in the order of
  their projects, then their types' names, and each entry's observations in the order of (`at`,
  `id`), so two merges of the same observations are equal whatever order
  they came in. It leaves both lists unchanged.

The types of a ping:

- `Launch = { id: string; helperId: string }`.
- `Usage`: the four counts `input_tokens`, `output_tokens`,
  `cache_read_input_tokens` and `cache_creation_input_tokens`, each a number.
- `PingResult = { ran: true; usage: Usage; model?: string } | { ran: false; reason: 'api-error' | 'timeout' | 'other' }`.
- `PingState = { id; helperId; gen; base; launchAt; latenessMs; type?; project?; helperProject?; model?; ttl?; pendingTool? }`:
  a ping in flight. `base` is the helper's base at the launch.
- `Outcome`: `reused`, `partly`, `rewritten`, `uncached`, `failed`.
  `StopReason`, `SkipReason`, `CalibrateReason` and `FailReason` are the reason
  codes of The log.
- `AgentView = { id; type?; status; kind; model?; lastRequest?; pendingTool? }`,
  with `lastRequest = { at; model; cacheTtl? }`.
- `HelperState = { id; type?; project?; gen; base; model?; ttl?; spent; prefix?; pings; mark?; warm; logged }`.
- `CoreState = { v: 2; session; project?; firstSeen?; unsharedMarked?; helpers; pings; calibration; backoffUntil; backoffMs; lastTickAt? }`.
  `helpers` is keyed by helper id, `pings` by ping id.

The types for unshared agent types:
`AgentView.type?: string`; `HelperState.type?: string` (the type from the
helper's row); `HelperState.project?: string` (the core's project when it
first saw the helper); `PingState.type?: string`, `PingState.project?: string`
and `PingState.helperProject?: string` (the helper's type, the core's project
and the helper's `project`, at the ping's launch);
`CoreState.project?: string` (the latest project the wiring read);
`CoreState.unsharedMarked?: string[]` (the types marked for the core's
project at its last tick, in name order);
`CoreState.firstSeen?: Record<string, string | null>` (for each listed
helper that has no state yet, the core's project when it first saw it,
`null` for none);
`TickInput.firstTick?: boolean` (true at the first tick that a copy of
the wiring runs);
`UnsharedObservation = { id: string; at: number; zero: boolean }`;
`UnsharedEntry = { project: string; type: string; seen: UnsharedObservation[] }`;
`Calibration.unshared?: UnsharedEntry[]`;
`Config.maxUnsharedPings` and `Config.unsharedForgetMs`; `unshared` in
`StopReason`; `unshared` and `unshared-end` in `CalibrateReason`;
`LogRecord.agentType?: string`. An entry kept by a build before the
per-project key has no `project`, so `mergeUnshared` drops it (no such
build was released).

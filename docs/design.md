# agent-keepalive: design of the first build

This is the specification that the code and its tests are built from. Issue #1
says what the first build does; this file says exactly how. When the code and
this file disagree, one of them is wrong: fix it, in the same pull request.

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

- **Helper**: an agent in `$.agent.list()` that is not one of this plugin's
  pings.
- **Ping**: an agent this plugin spawned: a fork of one helper
  (`$.agent.spawn` with `subagentType: "fork"` and `parentAgentId`).
- **Generation**: one real request of a helper, named by that request's
  start, `lastRequest.at`. A helper's next real request starts a new
  generation. A ping's own request is not a real request of the helper, even
  if the engine reports it as the helper's `lastRequest`.
- **Base**: the moment the helper's cache lifetime counts from. At the start
  of a generation it is the generation's `lastRequest.at`. After a ping that
  reused the prefix, it is that ping's request start.
- **Prefix**: the helper's cached context, measured from a ping's own usage
  as `cache_read_input_tokens + cache_creation_input_tokens + input_tokens`.
- **Weighted tokens**: tokens priced in units of one uncached input token:
  input 1, a five-minute cache write 1.25, a one-hour cache write 2, a cache
  read at the model's read price, output 5. These are the ratios of the
  published price list. The read price is 0.025 for Fable and Mythos 5.1 and
  5.2 (an id that contains `fable-5-1`, `fable-5-2`, `mythos-5-1` or
  `mythos-5-2`), 0.05 for Opus and Sonnet 5.5 and 5.6 (`opus-5-5`,
  `opus-5-6`, `sonnet-5-5` or `sonnet-5-6`), and 0.1 for any other model. A
  digit right after the version is the start of a date, so
  `claude-fable-5-20260609` is not 5.2. A cache write that the usage does not
  split by lifetime is priced as a five-minute write.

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
| `lateToleranceMs` | 5000 | how close to expiry a ping's request may start and still count as in time |
| `jumpMs` | 30000 | a timer that runs later than this is a clock jump, not a late timer |
| `samples` | 20 | how many recent delays and timer latenesses calibration keeps |
| `maxInFlight` | 3 | pings in flight at once, across all helpers |
| `deadlineMs` | 60000 | a ping still in flight this long after its launch is stopped |
| `backoffBaseMs` | 30000 | the first back-off after a failure |
| `backoffMaxMs` | 600000 | the longest back-off |
| `maxLaunchFailures` | 2 | launch failures in a row after which a helper is never pinged again |
| `maxUnsharedPings` | 2 | pings in a row of one agent type in one project that read nothing in time (less than a tenth of the prefix; Calibration, "Unshared agent types"), after which that type gets no pings in that project; also how many of an entry's latest observations are kept |
| `unsharedForgetMs` | 2592000000 | how long an unshared observation is kept after its time (30 days) |

## Eligibility

On each tick, a helper is eligible when all of these hold:

1. Its status is `running` or `waiting`.
2. It has a `lastRequest`, and `lastRequest.cacheTtl` is `"5m"`. A missing
   `cacheTtl` and `"1h"` are not eligible.
3. It is not one of this plugin's pings (`AgentView.own` is false).
4. It is not at the nesting limit: its depth is less than the engine's
   `AgentLimits.depth`. Depth counts the helper and its ancestors along
   `parentId` in the list: a helper with no `parentId` has depth 1.
5. It has no permanent mark: `server-tools` (a ping of it ran a server-side
   tool, which tool hooks cannot refuse) or `unforkable` (its launches failed
   `maxLaunchFailures` times in a row).
6. Its agent type (`AgentView.type`) is not marked unshared for the
   session's project in the calibration (Calibration, "Unshared agent
   types"). A helper with no known type, or a session with no known project,
   is not held by this rule.

A helper that is not eligible gets no ping. Rules 1 to 3 are silent: such a
helper is not waiting in a way the plugin covers. Rules 4 to 6 log one `stop`
line per generation (rule 6 with reason `unshared`).

An ended helper (`completed`, `failed`, `killed`), or one gone from the list,
has its state dropped. An `idle` helper keeps its state, but is not eligible.

## Generations

For each helper in the list with a `lastRequest`, at each tick:

- No state yet: create it. Generation and base are `lastRequest.at`.
- `lastRequest.at` equals the current generation: nothing changes.
- `lastRequest.at` equals the `lastRequest.at` of one of this plugin's ping
  rows whose `parentId` is this helper: nothing changes (the engine reported
  the ping's request as the helper's).
- Otherwise a new generation starts: generation and base become the new
  `lastRequest.at`; the spend, the ping count, the prefix, the generation's
  mark, the warm flag and the logged reasons reset; the permanent marks and
  the count of launch failures stay. A ping of the old generation still in
  flight is **superseded**: it runs to its end and is logged, and its result
  changes no state of the helper's generation (base, warm flag, spend, mark).
  Its delay, a confirmed miss and a failure still feed calibration and the
  back-off, a `reused` outcome still adds its agent type's `zero: false`
  observation (Calibration, "Unshared agent types"), and the facts it shows
  about the helper itself still count: a launch failure toward
  `maxLaunchFailures`, a server-side tool toward the `server-tools` mark.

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
  wait, and a ping that could not get a slot in time.

Due pings launch in order of `latest`, nearest first, while fewer than
`maxInFlight` pings are in flight. A due ping that gets no slot waits for the
next tick, and logs one `skip` line with reason `no-slot`. During a back-off
no ping launches, and a due ping logs one `skip` line with reason `backoff`.

**The give-up point.** When a ping is due, and a ping of this generation
has measured the prefix, a helper whose spend this generation is at least
`(1.25 - readPrice(model)) * prefix` weighted tokens gets no more pings this
generation: mark it `exhausted` and log a `stop` line instead of launching.
The first ping of a generation is never held by this rule.

**Order within a tick.** First the tick's lateness is recorded, then the
deadlines of pings in flight are checked, then each helper's generation,
eligibility and marks, then the due pings launch. Helpers are taken in
ascending order of id, and due pings with the same `latest` launch in that
order too, so the same input always gives the same output.

## Calibration

The ping time starts at `pingAfterStartMs`. It only moves earlier, never
later, and never below `pingAfterMinMs`. It is stored across sessions.

- **Delay.** Each ping's delay is its first-step time minus its launch time,
  recorded when its first step's result comes in. Each tick's lateness is
  how much later than `tickMs` after the previous tick it ran; a lateness
  above `jumpMs` is a clock jump and is not recorded. The last `samples` of each are kept. After each new sample:
  `bound = ttlMs - safetyMs - worstDelayMs - tickMs - worstLatenessMs`. If
  `pingAfterMs > bound`, set `pingAfterMs = max(bound, pingAfterMinMs)` and
  log a `calibrate` line with reason `delay`.
- **Confirmed miss.** A ping whose outcome is `rewritten` and whose
  first-step time is later than `base + ttlMs - lateToleranceMs` is a
  confirmed late ping: set
  `pingAfterMs = max(pingAfterMs - missStepMs, pingAfterMinMs)` and log a
  `calibrate` line with reason `miss`.
- **Unshared agent types.** A fork of a helper whose agent type restricts its
  tools shares none of the helper's cache: on Claude Code 2.1.332 the fork's
  request reads none of it (seen in the live pilot; the request is larger
  than the helper's prefix, and the cause is not known). A later fork of
  such a helper can read a small head of the cache and write the rest again
  (seen on Claude Code 2.1.345; most likely the head of an earlier fork's
  entry, still cached). What the pings show is kept per project and agent
  type: two projects can define different agents under one name, and the
  results of one must not stop the pings of the other.
  - **The project** is the session's project root, as `$.session.root()`
    gives it (an absolute path, kept as given). The wiring reads it at each
    tick, since `/cd` or a worktree move can change it during a session (a
    shell `cd` does not); a failed read keeps the project the core has. The
    core keeps the latest one (`CoreState.project`). Until a read succeeds
    the core has no project: rule 6 holds no helper, and no ping adds an
    observation.
  - Each project and agent type that a ping has judged has one entry,
    `{ project, type, seen }`: its latest observations, at most
    `maxUnsharedPings` of them. An observation is one ping's first-step
    result, `{ id, at, zero }`: the ping's agent id, the time of its
    first-step result (the `at` that `stepFinished` gets), and whether it
    read nothing (by the rule below). A ping keeps its helper's agent type
    and the core's project from its launch (`PingState.type`,
    `PingState.project`), and its observation goes to the entry of that
    project and type.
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
    line; a ping that shares none can still read the small head that an
    earlier fork left in the cache. In the rules of unshared agent types, a
    ping or an observation that "read nothing" is one that counts as
    reading nothing by this rule, and a zero-read ping is such a ping.
  - A `reused` ping of a known agent type and project adds an observation
    with `zero: false`: a ping of any generation, also one whose helper has
    left the list. A `reused` ping shows that the type shares the cache,
    whatever became of its helper; a zero-read ping counts only in the
    current generation, since outside it its cause is less clear.
  - No other outcome adds an observation. An observation whose `id` the
    entry already holds changes nothing: one result counts once, however
    many ways it reaches the core.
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

1. **Launch.** The core returns a `Launch` with a key it made. The wiring
   calls `$.agent.spawn({ prompt: PING_PROMPT, subagentType: "fork",
   parentAgentId, description })`, then reports `launched` with the agent id,
   or `launchFailed`.
2. **Ownership.** Every event of an agent the plugin spawned reaches the
   plugin's hooks with `next.origin.plugin` naming the plugin. The wiring
   treats an event as its own ping's when its `agentId` is a ping id it
   knows, or `next.origin.plugin` is this plugin's name and the event has an
   `agentId`. In the agent list, a row is its own when `spawnedBy` is this
   plugin's name. Ownership is decided from the first event; it does not wait
   for `$.agent.spawn` to resolve.
3. **One step.** At an owned ping's `turn.step` with index 0, the wiring
   passes the step on (`next`), with the helper's effort from the launch when
   one is known, records the step's time, and reports the result's usage. At
   any later index it answers the step itself, with no request:
   `stopReason: "end_turn"`, no tool uses, no usage.
4. **No tools.** Every `tool.call` of an owned ping is refused.
5. **The report.** An owned ping's `agent.report` is consumed (`{ consumed }`):
   the helper and its parent get no notice.
6. **The deadline.** A ping is in flight from its launch until its report
   (`pingEnded`). One still in flight `deadlineMs` after its launch is
   stopped (`TaskStop` with its id, where the engine accepts it) and frees
   its slot; if it had no first-step result, it counts as failed with reason
   `deadline`. A ping that ends with no first-step result before its deadline
   counts as failed with reason `ended-early`. A report or a step of a ping
   that is no longer in flight changes nothing.

The core does the bookkeeping for steps 3, 5 and 6; the wiring does the
engine calls. Events of one ping can reach the wiring before `$.agent.spawn`
resolves. The wiring enforces steps 3 to 5 at once, and keeps the core's
events for that agent until `launched` maps it to its launch, then delivers
them in order.

## A ping's outcome

From the first step's usage (`R` read, `W` written, `I` uncached input,
`P = R + W + I`):

| Outcome | When |
|---|---|
| `reused` | `R >= 0.9 * P` |
| `rewritten` | not reused, and `W >= 0.5 * P` |
| `uncached` | `R + W == 0` |
| `partly` | any other usage |
| `unknown` | the step ended with no usage |
| `failed` | the launch failed, or the deadline passed with no first-step result |

What each does, for a ping of the current generation:

- `reused`: the base becomes the ping's first-step time, and the helper is
  warm until `base + ttlMs`. The back-off resets.
- `rewritten` that is a confirmed miss (Calibration): move the ping time.
  The ping wrote the prefix again, so the base becomes its first-step time.
- Any other `rewritten` or `partly` with `W >= 0.1 * P`: a large write with
  no known cause. Mark the generation `suspended`, log a `stop` line. A
  `rewritten` one that read less than a tenth of its prefix
  (`R < 0.1 * P`) also counts toward the unshared mark of its agent type in
  its project (Calibration).
- `uncached`, `unknown`, or `partly` with a small write: no change to the
  base.
- `failed`: start or double the back-off. A launch failure also counts
  toward `maxLaunchFailures` for that helper; a reused ping resets that
  count.
- A first step that ran a server-side tool (`serverToolUses` not empty)
  marks the helper `server-tools` for good.

Every ping's weighted cost is added to its generation's spend, whatever its
outcome. A superseded ping's cost is logged, and added to nothing.

## The status line

N is the number of eligible helpers whose current generation had a `reused`
ping and whose `base + ttlMs` is still ahead. With N above 0, the wiring
appends ` ☀️N` to the end of the status line, through a `ui.render` hook on
the `StatusLine` component. With N at 0 it appends nothing.

## The log

One JSON object per line, in `<plugin data folder>/logs/<session id>.jsonl`:
the folder is `CLAUDE_PLUGIN_DATA` from `$.process.hookEnv()`. Names and
numbers only: never the text of a message, a prompt, a tool's input or a
refusal. A file keeps its last 5000 lines. Where the engine offers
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
| `ping` | `ping` | the ping's agent id, when known |
| `launchAt`, `requestAt`, `delayMs` | `ping` | launch time, first-step time, their difference |
| `latenessMs` | `ping` | the tick's lateness at launch |
| `read`, `write`, `write5m`, `write1h`, `input`, `output` | `ping` | the first step's token counts |
| `cost` | `ping` | weighted tokens |
| `prefix` | `ping` | `P`, when measured |
| `spent` | `ping`, `stop` | the generation's spend so far (on a `ping` line, only while the ping's generation is its helper's current one) |
| `outcome` | `ping` | the outcome |
| `superseded` | `ping` | `true` for a ping of an older generation |
| `reason` | `stop`, `skip`, `calibrate`, failed `ping` | a fixed code (below) |
| `pendingTool`, `pendingTimeoutMs`, `pendingBackground` | `ping`, `stop`, `skip` | the helper's tool call in progress (for a `ping` line, when the ping launched): its name, its time limit, its background flag |
| `pingAfterMs` | `ping`, `calibrate` | the ping time in force; for `calibrate`, the new value |
| `fromMs` | `calibrate` | the old ping time |
| `agentType` | `calibrate` with reason `unshared` or `unshared-end` | the agent type that the session stops pinging (`unshared`) or pings again (`unshared-end`) |

Reason codes: `cold`, `exhausted`, `suspended`, `server-tools`,
`unforkable`, `depth`, `unshared` (stops); `no-slot`, `backoff` (skips);
`miss`, `delay`, `unshared`, `unshared-end` (calibrate); `launch-denied`, `launch-error`, `deadline`, `ended-early`
(failed pings).

A `stop` or `skip` line is written once per helper, generation and reason. A
`ping` line is written once per ping, when its outcome is known: at its first
step's result, at a failed launch, at its deadline, or at an early end.

## State and reloads

The core's whole state (`CoreState`) is plain JSON. The wiring keeps it in
`$.state` after each change, so a reload of the plugin resumes the same
generations, spend and pings in flight, and still owns and consumes those
pings. The calibration (`Calibration`) is also kept in `$.store`, across
sessions. A state from another session id is not resumed. Nothing else
survives a reload. At the first tick that a copy runs, resumed or fresh,
the wiring passes `firstTick` to the core's tick (Calibration, "Unshared
agent types").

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
- When one first step gives both a delay sample and a confirmed miss, the
  delay rule applies first, then the miss. Each change of the ping time logs
  its own `calibrate` line; a rule that changes nothing logs none.
- A ping is past its deadline when `now >= launchAt + deadlineMs`.
- A back-off ends at `backoffUntil`: a launch at exactly that time is
  allowed. A tick in which one or more deadlines failed starts or doubles the
  back-off once. A `reused` ping clears both `backoffMs` and `backoffUntil`.

**Usage and outcomes**

- `classify` checks `R + W == 0` first: usage with nothing read or written
  is `uncached`, also when `P` is 0.
- The unshared line compares integers, `10 * R < P`: a `rewritten` ping
  that read exactly a tenth of its prefix (`10 * R == P`) does not count as
  reading nothing.
- A write split only in part is priced by its parts: `ephemeral_5m` at 1.25,
  `ephemeral_1h` at 2, and the rest of `cache_creation_input_tokens` at 1.25.
  A part the usage does not give counts as 0. A `ping` line carries
  `write5m` and `write1h` only when the usage gives them.
- A first step whose usage is `null` is a first-step result: the ping is
  measured, its outcome is `unknown`, and no `ended-early` follows.
- `stepFinished` at an index above 0 changes nothing. `stepStarted` for a
  ping the core does not know answers by the index alone and changes
  nothing.
- A `ping` line's `spent` includes that ping's own cost. A superseded ping's
  line carries its own generation as `gen`.
- Only `launch-denied` and `launch-error` count toward `maxLaunchFailures`;
  `deadline` and `ended-early` do not.

**Order of the checks for a due ping**

For a helper whose ping is due: first the give-up point (an `exhausted`
stop), then the back-off (a `backoff` skip), then a slot (a `no-slot` skip).
Only the first that applies is logged on that tick.

**Pings and helpers**

- A helper has at most one ping in flight, a superseded one included.
- A ping whose helper ended or left the list runs to its end or its
  deadline. Its result changes no helper state; calibration and the back-off
  still learn from it.
- A helper with a ping in flight is not checked for `due` or `cold` until
  the ping ends or reaches its deadline.
- A ping past its deadline before `launched` gave its id leaves the pings in
  flight with a failed `deadline` line that has no `ping` field. It is not in
  `stops`: the wiring cannot name it. Its later events change nothing.
- Depth: a helper with no `parentId` has depth 1. One whose parent is in the
  list has its parent's depth plus 1. One whose parent is not in the list has
  depth 2.
- `warmCount` counts a helper whose row is `running` or `waiting`, whose
  current generation had a `reused` ping, whose `base + ttlMs` is ahead, and
  whose row's `lastRequest.at` is its current generation or one of its own
  pings' request starts. A row that shows a generation no tick has seen yet
  is not counted.
- A `ping` line's pending tool is the helper's tool call in progress when
  the ping launched, kept in `PingState.pendingTool`.

**From the first reviews**

- Ids are any strings. The core keeps only own properties of its records, so
  an id such as `__proto__` or `constructor` works like any other.
- A row with no string `id` is skipped. A `lastRequest` with no finite `at`
  reads as no request (rule 2, silent). Usage whose `model` is not a string is
  priced at 0.1, the read price of any other model.
- A ping keeps the helper's `model` and `ttl` from its launch
  (`PingState.model`, `PingState.ttl`); its `ping` line carries those.
- A launch that succeeds (`launched`) ends a row of launch failures: the
  helper's count goes back to 0.
- A first-step result at or after the ping's deadline (`at >= launchAt +
  deadlineMs`) is ignored, as if it never came: the deadline rule applies
  (the tick logs `deadline`), no delay sample is recorded, and its usage is not
  counted. A delay below 0 (a clock that went back) is recorded as 0.
- A ping makes one model request in its whole life: `stepStarted` answers
  `end` at index 0 too when that ping's first step already started.
- A ping in flight with no id yet is mapped at a tick from the agent list: it
  takes the id of the own row whose `parentId` is its helper, whose id no
  ping of the core holds, and whose `startTime` is at or after the ping's
  `launchAt`. The row of an earlier ping of the helper, still listed after
  that ping ended, started before the launch and is not taken. A row with no
  `startTime` is not mapped from the list. With more than one such row, the
  lowest id is taken. The spawn's answer also maps the ping; the first to
  come maps it.
- A ping's result is read only from its own step records (`stepFinished`),
  never from a row's cumulative usage. A first-step result held by the wiring
  across a reload reaches the core when the ping is mapped (The wiring,
  below).
- At each tick the core remembers, for each helper, the `lastRequest.at` of
  each of its own ping rows in this generation (`HelperState.pingStarts`, the
  10 latest starts, whatever order they come in). A helper's
  `lastRequest.at` equal to one of them, or to the
  first-step time of one of its pings, is not a new generation, also once the
  ping's row has left the list. This is in addition to the rule of
  Generations: a `lastRequest.at` equal to that of a listed own ping row of
  the helper is not a new generation either, however many rows are listed.

**The wiring**

- The calibration is kept in `$.store` under the key `calibration`, as a
  plain `Calibration` object, written after each change to it.
- A state in `$.state` from another session id is not resumed: the session
  starts from `initialState`, with the stored calibration.
- The session id can change within one process: after `/clear`, and after an
  in-process resume, `session.end` fires with the old id and no
  `session.start` follows. The wiring then keeps its core state, its pings in
  flight and their ownership; it sets the state's `session` to the new id
  (`$.session.id()`), clears the state's `unsharedMarked` (so the next tick
  logs, in the new id's file, a line for each type marked for the project:
  Calibration, "Unshared agent types"), writes later log lines to the new
  id's file, reads the
  version of `$.state` again, and saves the state on that version (the host
  may have reset the session's state at the change). The wiring also compares
  `$.session.id()` with the state's `session` at each tick and does the same
  on a difference.
- A spawn result with neither `agentId` nor `deny` is a failed launch with
  reason `launch-error`.
- Each row's agent type (`AgentInfo.type`, the spawn's `subagentType`) is
  passed to the core as `AgentView.type`.
- The effort of a ping is not kept across a reload: a first step that comes
  after a reload passes with the engine's own effort.
- A held first step (its agent's id not yet mapped) takes the effort of the
  launch it belongs to when that launch can be told: when exactly one launch
  of this session is waiting for its spawn's answer, or when the agent list
  shows the agent's own row with a `parentId` that has one launch waiting.
  Otherwise it passes with the engine's own effort.
- A log file that cannot be read counts as empty. A write keeps the file's
  last 5000 lines.
- The engine's source scan refuses a module that passes `$` to a function
  made inside `register`: functions that take `$` are declared at the top of
  the module.
- Work that the wiring starts and does not await (a tick's launches and
  stops, the tick itself, the cleanup of old logs) catches the failure of
  each engine call in it: a call refused or failed there, as when an old copy
  runs on after a reload and the engine refuses its calls, ends that work
  quietly and leaves no rejection unhandled.
- The wiring passes index 0 once per owned agent id, also for an agent the
  core does not know. It keeps the ids whose index 0 has passed in `$.state`
  (the 500 latest), so the rule holds across a reload. Before an index 0
  passes, the wiring reads the passed ids and the held events in `$.state`:
  the step passes only when its id is neither among this copy's passed ids
  nor among those it read, nor the id of a ping whose end the held events
  bring. Two index-0 steps of one id that reach one copy at once never both
  pass.
- Events of an owned agent whose id the core does not know are held, enforced
  at once, and delivered in order when the spawn's answer or a tick maps the
  id; they are dropped at the ping's deadline. The wiring keeps the held
  events in `$.state` with the core's state (names and numbers only), so a
  reload keeps them: the new copy delivers them when a tick maps the id.
- The wiring writes `$.state` only with a conditional write on the version it
  last read or wrote, so an old copy of the plugin still settling after a
  reload cannot write over the new copy's state. A refused write is not
  retried by the old copy.
- After a refused write the copy reads the state again (a read after a
  refused write reads what stands, also within one hook). When no core state
  stands (the host cleared the session's state), it saves its state again.
  Otherwise another copy holds the state, and this copy is replaced: from
  then on it writes no log line, no core state and no calibration to the
  store, launches nothing, stops nothing and does not tick. (What it learned
  reaches the copy that holds the state as the events it hands over; a
  result that reaches a core twice counts once in any case, by its
  observation's `id`.) A copy learns that it is replaced at a save, before
  that save's write of the calibration, and writes none. It still enforces
  steps 3 to 5 of a ping's life
  for the events that reach it, and it adds each event of an owned agent that
  reaches it (a spawn's answer, a step's start or result, a report) to the
  held events in `$.state` (a conditional write on their version, read again
  and retried when refused).
- The copy that holds the state reads the held events at each tick and
  delivers them in order: those of an agent id its core knows, or of a launch
  that a held spawn's answer names, at once; the rest when the id is mapped.
- An end of a ping that has no first-step result reaches the core only at a
  tick of the copy that holds the state, after it has read the held events
  again, in the order of the events' times, and before it checks the
  deadlines. This holds for the end of a report that reaches the copy (the
  copy consumes the report at once, step 5, and adds its end to the held
  events) and for an end that another copy handed over: no other delivery
  (a hook, a spawn's answer, a session start) passes it to the core. A
  result that an old copy hands over in that time is then delivered before
  the end. The report of a ping that has a first-step result ends the ping
  at once.
- An event of a ping whose earlier events are still in the held events is
  added to them in the order of the events' times, and is delivered with
  them, never ahead of them. The step bound, the tool refusal and the
  report's consumption still act at once.
- Outside a tick, a ping's held events are delivered only when, in the order
  of their times, a first-step result comes before any end among them, or
  there is no end among them; otherwise, while the core has no first-step
  result of the ping, they wait for the tick. A report's end joins its
  ping's held events, by time, before any of them is delivered.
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
  (`$.session.root()`) right after the agent list and limits, then the
  store; its other reads keep the first build's order (the held events
  first). It passes the project to the core's tick (`project`); a failed
  read passes none, and the core keeps the project it has. So a mark another session learned reaches this session's
  eligibility within one tick. No other path reads the store: taking a
  result into the core commutes with the merge. A failed read changes
  nothing. At session start, the stored entries reach the core only through
  `mergeUnshared`, so a malformed stored entry or list is dropped, never
  used. A result that reaches the core before the first tick has merged a list
  resumed with the state (after a failed read at session start) reads that
  list with `mergeUnshared`'s checks, but without its expiry, cut or order:
  a malformed entry or observation is left out, and a list that is not an
  array counts as empty, so a malformed resumed list loses no result.

## The frozen interface

`agent-keepalive/hooks/core/index.ts` exports the types and functions below.
Their signatures do not change without a revision of this file. Each function
returns a new state and leaves its input unchanged.

- `DEFAULT_CONFIG: Config`, `PING_PROMPT: string`.
- `initialState(session, calibration?, config?) -> CoreState`.
- `tick(state, { now, agents, depthLimit, config, project, firstTick }) -> { state, launches, stops, logs }`:
  generations, eligibility, marks, deadlines, the ping time, launches, the
  unshared lines. `project` is the session's project root, or undefined
  when the wiring could not read it (the core then keeps the one it has).
  `firstTick` is true at the first tick that a copy of the wiring runs
  (resumed or fresh), and absent otherwise.
  `stops` are the ids of pings whose deadline passed this tick. `agents`
  carries, per agent, what the wiring knows of its tool call in progress.
- `launched(state, { key, pingId, at, config }) -> { state, logs }`.
- `launchFailed(state, { key, reason, at, config }) -> { state, logs }`.
- `stepStarted(state, { pingId, index, at }) -> { state, answer }`:
  `answer` is `pass` for index 0 and `end` for any later index.
- `stepFinished(state, { pingId, index, at, usage, serverToolUses, config }) -> { state, logs }`.
- `pingEnded(state, { pingId, status, at, config }) -> { state, logs }`.
- `warmCount(state, { now, agents, config }) -> number`: N of the status line.
- `classify(usage) -> Outcome`, `readPrice(model) -> number`,
  `weightedCost(usage) -> number`: helpers the rules above use.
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

The types gain, for unshared agent types (no signature changes):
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

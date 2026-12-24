// agent-keepalive's type contract: the core's data (docs/design.md), and the
// session's values in $.state. self-contained: the engine's validator allows
// no import here, so the core imports its types from this file.

export type Ttl = '5m' | '1h'

export type AgentStatus = 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'

/** The tool call an agent has in progress, as the wiring saw it start. Names and numbers only. */
export type PendingTool = {
  name: string
  /** the call's own time limit in milliseconds, when it has one (Bash `timeout`). */
  timeoutMs?: number
  /** the call's background flag, when it has one (Bash `run_in_background`). */
  background?: boolean
}

/** What the core reads of one row of `$.agent.list()`, plus what the wiring knows of it. */
export type AgentView = {
  id: string
  type?: string
  status: AgentStatus
  kind: 'local_agent' | 'in_process_teammate'
  model?: string
  lastRequest?: {
    /** the request's start, epoch milliseconds */
    at: number
    model: string
    cacheTtl?: Ttl
  }
  pendingTool?: PendingTool
  /** when the helper started, epoch milliseconds */
  startTime?: number
  /** the input of its requests to the model of `lastRequest` so far, added up; absent when the list does not say */
  sums?: Sums
  /** the size of its latest request, with the answer to it so far; absent when the list does not say */
  tokenCount?: number
}

/** Input tokens of a helper's requests to one model: read from the cache, written to it, and neither. */
export type Sums = {
  read: number
  write: number
  input: number
  /** requests to another model used the cache too: they can be the helper's own, from before a change of model */
  hasOthers?: true
}

/** The helper's sums before a return. A growth from them of no more than `tokens` is the waiting request itself. */
export type Baseline = Sums & { tokens: number }

/** What became of the cache of a wait that had a ping (docs/design.md, "What the pings saved"). */
export type Kept = 'whole' | 'part' | 'lost' | 'none' | 'unknown'

/** A wait with a ping, from its first launch until its `return` line is written. */
export type WaitState = {
  /** `<helper id>@<gen>`. opaque: nothing reads its parts */
  id: string
  helper: string
  /** the generation that waits */
  gen: number
  model?: string
  ttl?: Ttl
  /** the helper's `first` as it was at the launch */
  first?: true
  /** pings of the generation that ran, and what they cost together */
  ran: number
  spent: number
  /** of the last ping that ran: its prefix, what it read, and whether it was `partly` with no write */
  prefix?: number
  pingRead?: number
  isPart?: true
  /** the helper's sums before the return, and when they were read */
  base?: Baseline
  seenAt: number
  /** the sums with the return in them */
  after?: Sums
  /** `after` took in a request that can be the waiting one, or a return that is smaller */
  isUnsure?: true
  /** the next request's time, once one is known of */
  nextAt?: number
  /** the wait is over: a next request, or the helper's end */
  over?: true
  /** no later reading can add to the sums: the line is written now */
  done?: true
  /** the helper ended, and the list had shown no further request */
  isLast?: true
  /** the last tick did not list the helper */
  gone?: true
}

/** The token counts of one ping's result. */
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** What a call that resolved says of its ping: it ran, with its usage, or it failed. */
export type PingResult =
  | {
      ran: true
      usage: Usage
      /** the model the result names, when it names one */
      model?: string
    }
  | { ran: false; reason: 'api-error' | 'timeout' | 'other' }

export type Outcome = 'reused' | 'partly' | 'rewritten' | 'uncached' | 'failed'

export type StopReason = 'cold' | 'exhausted' | 'suspended' | 'unshared'
export type SkipReason = 'no-slot' | 'backoff' | 'refused'
export type CalibrateReason = 'miss' | 'delay' | 'unshared' | 'unshared-end'
export type FailReason = 'api-error' | 'timeout' | 'other' | 'deadline' | 'reload'

export type Config = {
  tickMs: number
  ttlMs: number
  pingAfterStartMs: number
  pingAfterMinMs: number
  missStepMs: number
  safetyMs: number
  defaultDelayMs: number
  lateToleranceMs: number
  jumpMs: number
  samples: number
  maxInFlight: number
  deadlineMs: number
  backoffBaseMs: number
  backoffMaxMs: number
  maxUnsharedPings: number
  unsharedForgetMs: number
}

/** What calibration keeps, in the session's state and across sessions. */
export type UnsharedObservation = { id: string; at: number; zero: boolean }
export type UnsharedEntry = { project: string; type: string; seen: UnsharedObservation[] }

export type Calibration = {
  unshared?: UnsharedEntry[]
  pingAfterMs: number
  /** recent launch delays in ms, oldest first, at most `samples` */
  delays: number[]
  /** recent timer latenesses in ms, oldest first, at most `samples` */
  lateness: number[]
}

/** One helper's state. */
export type HelperState = {
  id: string
  type?: string
  /** the core's project when it first saw the helper, kept across its generations */
  project?: string
  /** the current generation: the helper's `lastRequest.at` */
  gen: number
  /** the moment the cache lifetime counts from */
  base: number
  model?: string
  ttl?: Ttl
  /** weighted tokens spent by this generation's pings */
  spent: number
  /** the prefix, once a ping of this generation measured it */
  prefix?: number
  /** pings launched this generation, the refused ones left out */
  pings: number
  /** set once this generation gets no more pings */
  mark?: 'cold' | 'exhausted' | 'suspended'
  /** true after a ping of this generation that reused the prefix, until a later one moves the base for a part of the prefix only */
  warm: boolean
  /** the reasons already logged this generation (stop and skip). `refused` here also puts the helper after the others when pings launch */
  logged: string[]
  /** set while the helper is in its first run and the plugin saw it start: its list sums are that run's */
  first?: true
}

/** One ping in flight, from its launch until its call settles. */
export type PingState = {
  /** `<helper id>@<launchAt>`, made at the launch. opaque: nothing reads its parts */
  id: string
  /** session project at launch */
  project?: string
  /** helper type at launch */
  type?: string
  /** the helper's `project` at launch: the core's project when it first saw the helper */
  helperProject?: string
  helperId: string
  gen: number
  /** the helper's base when the ping launched */
  base: number
  launchAt: number
  /** the lateness of the tick that launched it */
  latenessMs: number
  /** the helper's tool call in progress when the ping launched */
  pendingTool?: PendingTool
  /** the helper's model and cache lifetime when the ping launched */
  model?: string
  ttl?: Ttl
}

export type CoreState = {
  firstSeen?: Record<string, string | null>
  project?: string
  unsharedMarked?: string[]
  v: 2
  session: string
  helpers: Record<string, HelperState>
  /** pings in flight, by ping id */
  pings: Record<string, PingState>
  calibration: Calibration
  /** no launch before this time */
  backoffUntil: number
  /** the current back-off step, 0 when there is none */
  backoffMs: number
  lastTickAt?: number
  /** the session's switch: only `true` means off, and a state without it has the pings on */
  pingsOff?: boolean
  /** the waits with a ping that have no `return` line yet, by wait id */
  waits?: Record<string, WaitState>
  /** the time of the last request of each helper's last run that ended, by helper id. 0 when it is not known */
  ended?: Record<string, number>
  /** the plugin hears of each run of a helper that started after this time. `null`: the next tick sets it */
  since?: number | null
}

/** A ping the wiring is to send. */
export type Launch = {
  /** the ping's id */
  id: string
  helperId: string
}

export type LogRecord = {
  v: 1
  at: number
  event: 'ping' | 'stop' | 'skip' | 'calibrate' | 'return'
  session: string
  helper?: string
  gen?: number
  model?: string
  ttl?: Ttl
  ping?: string
  launchAt?: number
  requestAt?: number
  delayMs?: number
  latenessMs?: number
  read?: number
  write?: number
  input?: number
  output?: number
  cost?: number
  prefix?: number
  spent?: number
  outcome?: Outcome
  superseded?: true
  reason?: StopReason | SkipReason | CalibrateReason | FailReason
  pendingTool?: string
  pendingTimeoutMs?: number
  pendingBackground?: boolean
  pingAfterMs?: number
  agentType?: string
  fromMs?: number
  nextAt?: number
  pings?: number
  kept?: Kept
  keptTokens?: number
}

export type TickInput = { firstTick?: boolean; project?: string; now: number; agents: readonly AgentView[]; config: Config }
export type TickOutput = { state: CoreState; launches: Launch[]; logs: LogRecord[] }
export type Logged = { state: CoreState; logs: LogRecord[] }

declare module 'claude-code' {
  interface PluginState {
    'agent-keepalive': {
      // the core's whole state, written after each change, so that a reload
      // resumes the same generations, spend, back-off and switch, and closes
      // the pings that were in flight.
      core: CoreState | null
    }
  }
}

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
  parentId?: string
  kind: 'local_agent' | 'in_process_teammate'
  model?: string
  lastRequest?: {
    /** the request's start, epoch milliseconds */
    at: number
    model: string
    effort?: string | number
    cacheTtl?: Ttl
  }
  /** true for an agent this plugin spawned (a ping) */
  own: boolean
  pendingTool?: PendingTool
  /** when the agent started, epoch milliseconds (the engine's `AgentInfo.startTime`) */
  startTime?: number
}

/** One model response's token counts (the engine's `TurnUsage`). */
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_5m_input_tokens?: number
  ephemeral_1h_input_tokens?: number
  model: string
}

export type Outcome = 'reused' | 'partly' | 'rewritten' | 'uncached' | 'unknown' | 'failed'

export type StopReason = 'cold' | 'exhausted' | 'suspended' | 'server-tools' | 'unforkable' | 'depth' | 'unshared'
export type SkipReason = 'no-slot' | 'backoff'
export type CalibrateReason = 'miss' | 'delay' | 'unshared' | 'unshared-end'
export type FailReason = 'launch-denied' | 'launch-error' | 'deadline' | 'ended-early'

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
  maxLaunchFailures: number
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
  /** the current generation: the helper's real `lastRequest.at` */
  gen: number
  /** the moment the cache lifetime counts from */
  base: number
  model?: string
  ttl?: Ttl
  /** weighted tokens spent by this generation's pings */
  spent: number
  /** the prefix, once a ping of this generation measured it */
  prefix?: number
  /** pings launched this generation */
  pings: number
  /** set once this generation gets no more pings */
  mark?: 'cold' | 'exhausted' | 'suspended'
  /** set for good: the helper never gets a ping */
  permanent?: 'server-tools' | 'unforkable'
  /** launch failures in a row */
  launchFailures: number
  /** true once a ping of this generation reused the prefix */
  warm: boolean
  /** the reasons already logged this generation (stop and skip) */
  logged: string[]
  /** the request starts of this generation's pings, as their rows showed them (the last 10) */
  pingStarts?: number[]
}

/** One ping, from its launch until it ends. */
export type PingState = {
  /** session project at launch */
  project?: string
  /** helper type at launch */
  type?: string
  /** the helper's `project` at launch: the core's project when it first saw the helper */
  helperProject?: string
  /** the core's key for the launch */
  key: string
  /** the agent id, once `launched` reports it */
  pingId?: string
  helperId: string
  gen: number
  /** the helper's base when the ping launched */
  base: number
  launchAt: number
  latenessMs: number
  /** the first step's time */
  requestAt?: number
  /** true once the first step's result is in */
  measured: boolean
  /** true once the ping line is written */
  logged: boolean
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
  v: 1
  session: string
  helpers: Record<string, HelperState>
  /** pings in flight, by key */
  pings: Record<string, PingState>
  calibration: Calibration
  /** no launch before this time */
  backoffUntil: number
  /** the current back-off step, 0 when there is none */
  backoffMs: number
  lastTickAt?: number
  nextKey: number
}

/** A ping the wiring is to spawn. */
export type Launch = {
  key: string
  helperId: string
  /** the helper's effort at its last request, for the ping's first step */
  effort?: string | number
}

export type LogRecord = {
  v: 1
  at: number
  event: 'ping' | 'stop' | 'skip' | 'calibrate'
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
  write5m?: number
  write1h?: number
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
}

export type TickInput = { firstTick?: boolean; project?: string; now: number; agents: readonly AgentView[]; depthLimit: number; config: Config }
export type TickOutput = { state: CoreState; launches: Launch[]; stops: string[]; logs: LogRecord[] }
export type Logged = { state: CoreState; logs: LogRecord[] }

declare module 'claude-code' {
  interface PluginState {
    'agent-keepalive': {
      // the core's whole state, written after each change, so that a reload
      // resumes the same generations, spend and pings in flight.
      core: CoreState | null
      // the events of this plugin's pings that the core has not taken yet,
      // by agent id, each in the order it came: those whose agent id the core
      // does not know yet, held until the spawn's answer or a tick maps the
      // id, so that a reload keeps them; and those an old copy of the plugin,
      // replaced after a reload, handed over to the copy that holds the state.
      // names and numbers only.
      held: {
        session: string
        agents: Record<
          string,
          (
            | { kind: 'step'; index: number; at: number }
            | { kind: 'result'; at: number; usage: Usage | null; serverToolUses: number }
            | { kind: 'end'; status: 'completed' | 'failed' | 'stopped'; at: number; deferUntilTick?: boolean }
          )[]
        >
        // the spawns' answers a replaced copy handed over, each with the core's
        // key of its launch: the agent id it started, or the reason it failed.
        launches?: { key: string; at: number; agentId?: string; reason?: 'launch-denied' | 'launch-error' }[]
        // the owned agent ids whose step at index 0 went on to the engine,
        // oldest first: the 500 latest.
        passed?: string[]
      } | null
    }
  }
}

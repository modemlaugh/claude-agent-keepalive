// the core of agent-keepalive: pure functions over plain JSON data. no `$`,
// no clock, no I/O. docs/design.md is the specification; this file is its
// frozen interface. every function returns a new state and leaves its input
// unchanged.

import type {
  Ttl,
  AgentStatus,
  PendingTool,
  AgentView,
  Usage,
  Outcome,
  StopReason,
  SkipReason,
  CalibrateReason,
  FailReason,
  Config,
  Calibration,
  HelperState,
  PingState,
  CoreState,
  Launch,
  LogRecord,
  TickInput,
  TickOutput,
  Logged,
} from '../../types'

export type {
  Ttl,
  AgentStatus,
  PendingTool,
  AgentView,
  Usage,
  Outcome,
  StopReason,
  SkipReason,
  CalibrateReason,
  FailReason,
  Config,
  Calibration,
  HelperState,
  PingState,
  CoreState,
  Launch,
  LogRecord,
  TickInput,
  TickOutput,
  Logged,
}

export const DEFAULT_CONFIG: Config = {
  tickMs: 5000,
  ttlMs: 300000,
  pingAfterStartMs: 270000,
  pingAfterMinMs: 150000,
  missStepMs: 15000,
  safetyMs: 5000,
  defaultDelayMs: 10000,
  lateToleranceMs: 5000,
  jumpMs: 30000,
  samples: 20,
  maxInFlight: 3,
  deadlineMs: 60000,
  backoffBaseMs: 30000,
  backoffMaxMs: 600000,
  maxLaunchFailures: 2,
}

/** The prompt each ping sends. */
export const PING_PROMPT =
  'This is an automated keepalive check from the agent-keepalive plugin, not a task. ' +
  'Reply with the single word ok, and use no tools.'

const notBuilt = (name: string): never => {
  throw new Error(`agent-keepalive core: ${name} is not built yet`)
}

export function initialState(session: string, calibration?: Calibration, config: Config = DEFAULT_CONFIG): CoreState {
  return notBuilt(`initialState(${session}, ${calibration === undefined ? '' : 'calibration'}, ${config.tickMs})`)
}

export function tick(state: CoreState, input: TickInput): TickOutput {
  return notBuilt(`tick(${state.session}, ${input.now})`)
}

export function launched(state: CoreState, input: { key: string; pingId: string; at: number; config: Config }): Logged {
  return notBuilt(`launched(${state.session}, ${input.key})`)
}

export function launchFailed(
  state: CoreState,
  input: { key: string; reason: 'launch-denied' | 'launch-error'; at: number; config: Config },
): Logged {
  return notBuilt(`launchFailed(${state.session}, ${input.key})`)
}

export function stepStarted(
  state: CoreState,
  input: { pingId: string; index: number; at: number },
): { state: CoreState; answer: 'pass' | 'end' } {
  return notBuilt(`stepStarted(${state.session}, ${input.pingId})`)
}

export function stepFinished(
  state: CoreState,
  input: { pingId: string; index: number; at: number; usage: Usage | null; serverToolUses: number; config: Config },
): Logged {
  return notBuilt(`stepFinished(${state.session}, ${input.pingId})`)
}

export function pingEnded(
  state: CoreState,
  input: { pingId: string; status: 'completed' | 'failed' | 'stopped'; at: number; config: Config },
): Logged {
  return notBuilt(`pingEnded(${state.session}, ${input.pingId})`)
}

export function warmCount(state: CoreState, input: { now: number; agents: readonly AgentView[]; config: Config }): number {
  return notBuilt(`warmCount(${state.session}, ${input.now})`)
}

export function classify(usage: Usage | null): Outcome {
  return notBuilt(`classify(${usage === null ? 'null' : usage.model})`)
}

export function readPrice(model: string): number {
  return notBuilt(`readPrice(${model})`)
}

export function weightedCost(usage: Usage): number {
  return notBuilt(`weightedCost(${usage.model})`)
}

// shared builders for the core's tests (tests/core-*.test.ts). made-up ids
// and round numbers only. time is driven by the `now` and `at` values the
// tests pass: the core has no clock.
//
// a note on ticks: each tick after the first records its lateness (how much
// later than `tickMs` after the previous tick it ran), and a lateness sample
// can move the ping time (docs/design.md, Calibration). a test that does not
// test calibration keeps its ticks either 5 to 15 seconds apart (lateness 0
// to 10000, which moves nothing) or more than 35 seconds apart (a clock jump,
// not recorded).
import { expect } from 'claude-code/testing'
import { DEFAULT_CONFIG, initialState, tick, pingRefused, pingSettled } from '../hooks/core'
import type {
  AgentStatus,
  AgentView,
  Calibration,
  Config,
  CoreState,
  LogRecord,
  PendingTool,
  PingResult,
  TickOutput,
  Ttl,
  Usage,
} from '../hooks/core'

export const SESSION = 'session-1'
/** a helper's first request starts here */
export const T0 = 1_000_000
/** a model with read price 0.05 */
export const MODEL = 'claude-opus-5-5'
/** a model with read price 0.1 */
export const OTHER_MODEL = 'claude-opus-4-1'

/** with DEFAULT_CONFIG: due = base + pingAfterStartMs */
export const DUE = 270_000
/** with DEFAULT_CONFIG and no measured delay: latest = base + ttlMs - safetyMs - defaultDelayMs */
export const LATEST = 285_000

export const config = (over: Partial<Config> = {}): Config => ({ ...DEFAULT_CONFIG, ...over })

export const calibration = (over: Partial<Calibration> = {}): Calibration => ({
  pingAfterMs: 270_000,
  delays: [],
  lateness: [],
  ...over,
})

export const fresh = (cal?: Calibration, cfg: Config = DEFAULT_CONFIG): CoreState => ({ ...initialState(SESSION, cal, cfg), project: '/projects/demo' })

export type HelperOptions = {
  status?: AgentStatus
  /** the cache lifetime of the last request; `null` leaves `cacheTtl` out */
  ttl?: Ttl | null
  pendingTool?: PendingTool
  model?: string
}

/** a helper row of the agent list. `at` is its `lastRequest.at`; `null` gives it no `lastRequest`. */
export function helper(id: string, at: number | null, opts: HelperOptions = {}): AgentView {
  const model = opts.model ?? MODEL
  const row: AgentView = { id, status: opts.status ?? 'running', kind: 'local_agent', model }
  if (opts.pendingTool !== undefined) row.pendingTool = opts.pendingTool
  if (at !== null) {
    const lastRequest: NonNullable<AgentView['lastRequest']> = { at, model }
    const ttl = opts.ttl === undefined ? '5m' : opts.ttl
    if (ttl !== null) lastRequest.cacheTtl = ttl
    row.lastRequest = lastRequest
  }
  return row
}

/** a result's usage. `read`, `write` and `input` make the prefix P. */
export function usage(u: { read: number; write: number; input: number; output?: number }): Usage {
  return {
    input_tokens: u.input,
    output_tokens: u.output ?? 0,
    cache_read_input_tokens: u.read,
    cache_creation_input_tokens: u.write,
  }
}

/** reused: P = 100000, weighted cost 1000 + 99000 * 0.05 + 10 * 5 = 6000 */
export const REUSED = usage({ read: 99_000, write: 0, input: 1_000, output: 10 })
/** rewritten: P = 100000, W = 100000 */
export const REWRITTEN = usage({ read: 0, write: 100_000, input: 0, output: 10 })
/** uncached: R + W == 0 */
export const UNCACHED = usage({ read: 0, write: 0, input: 100_000, output: 10 })
/** partly with a small write: P = 100000, W = 5000 (5%) */
export const PARTLY_SMALL = usage({ read: 85_000, write: 5_000, input: 10_000, output: 10 })
/** partly with a large write: P = 100000, W = 10000 (exactly 10%) */
export const PARTLY_LARGE = usage({ read: 80_000, write: 10_000, input: 10_000, output: 10 })

/** one tick. `firstTick` as the wiring gives it: true at the first tick that a copy of it runs */
export function tickAt(state: CoreState, now: number, agents: readonly AgentView[], cfg: Config = DEFAULT_CONFIG, firstTick?: boolean): TickOutput {
  return tick(state, { now, agents, config: cfg, firstTick })
}

export type Run = { state: CoreState; logs: LogRecord[] }

/** a tick that must launch exactly one ping. `id` is the one the core gave it */
export function launchOne(
  state: CoreState,
  now: number,
  agents: readonly AgentView[],
  cfg: Config = DEFAULT_CONFIG,
): Run & { id: string; helperId: string } {
  const t = tickAt(state, now, agents, cfg)
  expect(t.launches).toHaveLength(1)
  return { state: t.state, logs: t.logs, ...t.launches[0]! }
}

/** the ping ran: started at `requestAt`, its result in at `requestAt + 1000`. `model` is the one the result names */
export function measure(state: CoreState, id: string, requestAt: number, u: Usage, cfg: Config = DEFAULT_CONFIG, model?: string): Run {
  return pingSettled(state, { id, result: { ran: true, usage: u, model }, requestAt, at: requestAt + 1_000, config: cfg })
}

/** the ping's call resolved at `at` with a failure. it started at its launch */
export function fail(
  state: CoreState,
  id: string,
  at: number,
  reason: Extract<PingResult, { ran: false }>['reason'] = 'api-error',
  cfg: Config = DEFAULT_CONFIG,
): Run {
  return pingSettled(state, { id, result: { ran: false, reason }, requestAt: state.pings[id]!.launchAt, at, config: cfg })
}

/** the ping's call threw at `at` */
export function refuse(state: CoreState, id: string, at: number, cfg: Config = DEFAULT_CONFIG): Run {
  return pingRefused(state, { id, at, config: cfg })
}

/** a whole ping, the only one the tick at `now` launches: started at `requestAt`, its result in a second later */
export function wholePing(
  state: CoreState,
  now: number,
  agents: readonly AgentView[],
  requestAt: number,
  u: Usage,
  cfg: Config = DEFAULT_CONFIG,
): Run & { id: string } {
  const a = launchOne(state, now, agents, cfg)
  const b = measure(a.state, a.id, requestAt, u, cfg)
  return { state: b.state, logs: [...a.logs, ...b.logs], id: a.id }
}

/** the log lines of one event (and reason, when given) */
export function lines(logs: readonly LogRecord[], event: LogRecord['event'], reason?: LogRecord['reason']): LogRecord[] {
  return logs.filter(l => l.event === event && (reason === undefined || l.reason === reason))
}

/** the single element of a list */
export function one<T>(xs: readonly T[]): T {
  expect(xs).toHaveLength(1)
  return xs[0]!
}

/** a plain JSON copy, as a reload would read it back */
export const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

/** numbers equal up to floating-point rounding */
export function near(received: number | undefined, expected: number): void {
  expect(received).toBeDefined()
  expect(Math.abs((received ?? Number.NaN) - expected)).toBeLessThan(1e-6)
}

// Independent observation oracle and deterministic generator shared by property tests.
export function unsharedReference(lists: unknown[], now: number, cfg: Config): UnsharedEntry[] {
  const facts: { project: string; type: string; observation: UnsharedObservation }[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (entry === null || typeof entry !== 'object' || typeof entry.project !== 'string' || typeof entry.type !== 'string' || !Array.isArray(entry.seen)) continue
      for (const o of entry.seen) {
        if (o === null || typeof o !== 'object' || typeof o.id !== 'string' || o.id.length === 0 || typeof o.at !== 'number' || !Number.isFinite(o.at) || typeof o.zero !== 'boolean') continue
        if (o.at < now - cfg.unsharedForgetMs) continue
        if (!facts.some(f => f.project === entry.project && f.type === entry.type && f.observation.id === o.id)) facts.push({ project: entry.project, type: entry.type, observation: { id: o.id, at: o.at, zero: o.zero } })
      }
    }
  }
  const keys = facts.map(f => [f.project, f.type] as const).filter((key, i, all) => all.findIndex(k => k[0] === key[0] && k[1] === key[1]) === i)
  keys.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
  return keys.map(([project, type]) => {
    const observations = facts.filter(f => f.project === project && f.type === type).map(f => f.observation)
    observations.sort((a, b) => a.at === b.at ? (a.id === b.id ? 0 : a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1)
    return { project, type, seen: observations.slice(Math.max(0, observations.length - cfg.maxUnsharedPings)) }
  })
}
export function unsharedRandom(seed: number) {
  let state = seed
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296 }
}

import type { UnsharedEntry, UnsharedObservation } from '../hooks/core'

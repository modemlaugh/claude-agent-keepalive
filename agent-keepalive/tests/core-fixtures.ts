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
import { DEFAULT_CONFIG, initialState, tick, launched, stepStarted, stepFinished, pingEnded } from '../hooks/core'
import type {
  AgentStatus,
  AgentView,
  Calibration,
  Config,
  CoreState,
  LogRecord,
  PendingTool,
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
/** a nesting limit no test helper reaches unless the test says so */
export const DEPTH = 5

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
  parentId?: string
  effort?: string | number
  pendingTool?: PendingTool
  model?: string
}

/** a helper row of the agent list. `at` is its `lastRequest.at`; `null` gives it no `lastRequest`. */
export function helper(id: string, at: number | null, opts: HelperOptions = {}): AgentView {
  const model = opts.model ?? MODEL
  const row: AgentView = { id, status: opts.status ?? 'running', kind: 'local_agent', model, own: false }
  if (opts.parentId !== undefined) row.parentId = opts.parentId
  if (opts.pendingTool !== undefined) row.pendingTool = opts.pendingTool
  if (at !== null) {
    const lastRequest: NonNullable<AgentView['lastRequest']> = { at, model }
    const ttl = opts.ttl === undefined ? '5m' : opts.ttl
    if (ttl !== null) lastRequest.cacheTtl = ttl
    if (opts.effort !== undefined) lastRequest.effort = opts.effort
    row.lastRequest = lastRequest
  }
  return row
}

/** a row of the agent list for one of this plugin's pings (`own`), a fork of `parentId`. */
export function pingRow(id: string, parentId: string, at: number | null): AgentView {
  const row: AgentView = { id, status: 'running', kind: 'local_agent', model: MODEL, parentId, own: true }
  if (at !== null) row.lastRequest = { at, model: MODEL, cacheTtl: '5m' }
  return row
}

/** a step's usage. `read`, `write` and `input` make the prefix P; `w5m`/`w1h` split the write when given. */
export function usage(u: { read: number; write: number; input: number; output?: number; w5m?: number; w1h?: number; model?: string }): Usage {
  const out: Usage = {
    input_tokens: u.input,
    output_tokens: u.output ?? 0,
    cache_read_input_tokens: u.read,
    cache_creation_input_tokens: u.write,
    model: u.model ?? MODEL,
  }
  if (u.w5m !== undefined) out.ephemeral_5m_input_tokens = u.w5m
  if (u.w1h !== undefined) out.ephemeral_1h_input_tokens = u.w1h
  return out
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

/** one tick */
export function tickAt(state: CoreState, now: number, agents: readonly AgentView[], cfg: Config = DEFAULT_CONFIG, depthLimit: number = DEPTH): TickOutput {
  return tick(state, { now, agents, depthLimit, config: cfg })
}

export type Run = { state: CoreState; logs: LogRecord[] }

/** a tick that must launch exactly one ping, reported launched as `pingId` at the tick's time */
export function launchOne(
  state: CoreState,
  now: number,
  agents: readonly AgentView[],
  pingId: string,
  cfg: Config = DEFAULT_CONFIG,
): Run & { key: string; helperId: string } {
  const t = tickAt(state, now, agents, cfg)
  expect(t.launches).toHaveLength(1)
  const launch = t.launches[0]!
  const l = launched(t.state, { key: launch.key, pingId, at: now, config: cfg })
  return { state: l.state, logs: [...t.logs, ...l.logs], key: launch.key, helperId: launch.helperId }
}

/** the ping's first step: started at `requestAt` (answered `pass`), its result in at `requestAt + 1000` */
export function measure(
  state: CoreState,
  pingId: string,
  requestAt: number,
  u: Usage | null,
  cfg: Config = DEFAULT_CONFIG,
  serverToolUses = 0,
): Run {
  const s = stepStarted(state, { pingId, index: 0, at: requestAt })
  expect(s.answer).toBe('pass')
  const f = stepFinished(s.state, { pingId, index: 0, at: requestAt + 1_000, usage: u, serverToolUses, config: cfg })
  return { state: f.state, logs: f.logs }
}

/** the ping's report */
export function end(state: CoreState, pingId: string, at: number, cfg: Config = DEFAULT_CONFIG, status: 'completed' | 'failed' | 'stopped' = 'completed'): Run {
  return pingEnded(state, { pingId, status, at, config: cfg })
}

/**
 * a whole ping of `helper-a` (gen `T0` unless `agents` says otherwise): launched at `now`, first step at
 * `requestAt`, ended (completed) after its result.
 */
export function wholePing(
  state: CoreState,
  now: number,
  agents: readonly AgentView[],
  pingId: string,
  requestAt: number,
  u: Usage | null,
  cfg: Config = DEFAULT_CONFIG,
): Run {
  const a = launchOne(state, now, agents, pingId, cfg)
  const b = measure(a.state, pingId, requestAt, u, cfg)
  const c = end(b.state, pingId, requestAt + 2_000, cfg)
  return { state: c.state, logs: [...a.logs, ...b.logs, ...c.logs] }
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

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

export const fresh = (cal?: Calibration, cfg: Config = DEFAULT_CONFIG): CoreState => initialState(SESSION, cal, cfg)

export type HelperOptions = {
  status?: AgentStatus
  /** the cache lifetime of the last request; `null` leaves `cacheTtl` out */
  ttl?: Ttl | null
  parentId?: string
  effort?: string | number
  pendingTool?: PendingTool
  model?: string
  /** the helper's agent type (`AgentView.type`); left out when not given */
  type?: string
  /** the row's kind; `local_agent` when not given */
  kind?: AgentView['kind']
}

/** a helper row of the agent list. `at` is its `lastRequest.at`; `null` gives it no `lastRequest`. */
export function helper(id: string, at: number | null, opts: HelperOptions = {}): AgentView {
  const model = opts.model ?? MODEL
  const row: AgentView = { id, status: opts.status ?? 'running', kind: opts.kind ?? 'local_agent', model, own: false }
  if (opts.parentId !== undefined) row.parentId = opts.parentId
  if (opts.pendingTool !== undefined) row.pendingTool = opts.pendingTool
  if (opts.type !== undefined) row.type = opts.type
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

/** a seeded generator (mulberry32): the same seed gives the same values in every run */
export type Random = {
  /** a number in [0, 1) */
  next: () => number
  /** an integer in [0, n) */
  int: (n: number) => number
  pick: <T>(xs: readonly T[]) => T
  chance: (p: number) => boolean
}

export function seeded(seed: number): Random {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number): number => Math.floor(next() * n)
  return { next, int, pick: xs => xs[int(xs.length)]!, chance: p => next() < p }
}

/**
 * `count` cases made from one seeded generator, each checked in turn. a failure names the seed, the
 * case's index and the case itself, so the same run gives it again.
 */
export function forCases<C>(seed: number, count: number, make: (r: Random, i: number) => C, check: (c: C, i: number) => void): void {
  const r = seeded(seed)
  for (let i = 0; i < count; i++) {
    const c = make(r, i)
    try {
      check(c, i)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`seed ${seed}, case ${i} of ${count}: ${JSON.stringify(c)}\n${message}`)
    }
  }
}

/** numbers equal up to floating-point rounding */
export function near(received: number | undefined, expected: number): void {
  expect(received).toBeDefined()
  expect(Math.abs((received ?? Number.NaN) - expected)).toBeLessThan(1e-6)
}

// -- agent types (docs/design.md, rule 6 of "Eligibility" and "Agent types"): a small reference model written from
// the design's words, and the generated values of the tests of rule 6 --

/** rule 6: a helper is held when its view has a `type` that `config.agentTypes` does not hold, compared exactly */
export const isHeldByType = (agentTypes: readonly string[], type: string | undefined): boolean =>
  type !== undefined && !agentTypes.some(listed => listed === type)

/** a config with this list of agent types, the rest as `over` gives it */
export const withTypes = (agentTypes: readonly string[], over: Partial<Config> = {}): Config => config({ ...over, agentTypes: [...agentTypes] })

/** the lines of one helper */
export const ofHelper = (logs: readonly LogRecord[], id: string): LogRecord[] => logs.filter(line => line.helper === id)

// names of agent types: the default one and others, the engine's type of a teammate spawned as none, names that
// differ from them by case only, names of an object's own properties, names outside ASCII, names with spaces
// around or inside, and empty.
export const AGENT_TYPE_NAMES = [
  'general-purpose',
  'General-Purpose',
  'GENERAL-PURPOSE',
  'Explore',
  'explore',
  'EXPLORE',
  'Plan',
  'code-reviewer',
  'statusline-setup',
  'fork',
  'teammate',
  '__proto__',
  'constructor',
  'toString',
  'hasOwnProperty',
  'valueOf',
  'Ébauche',
  'ébauche',
  'エージェント',
  'агент',
  'Агент',
  ' Explore',
  'Explore ',
  'my agent',
  '',
] as const

export const PROPERTY_NAMES: readonly string[] = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']

/** a list of agent types for `config.agentTypes`: general-purpose among some others, in any order, at times a repeat */
export function agentTypeList(r: Random): string[] {
  const out = ['general-purpose']
  const n = r.int(5)
  for (let i = 0; i < n; i++) out.push(r.pick(AGENT_TYPE_NAMES.filter(name => name !== '')))
  // general-purpose at any place in the list
  const at = r.int(out.length)
  ;[out[0], out[at]] = [out[at]!, out[0]!]
  return out
}

/** a helper's type: one of the list's, one of the other names, or none */
export function agentTypeOf(r: Random, listed: readonly string[]): string | undefined {
  const roll = r.next()
  if (roll < 0.15) return undefined
  if (roll < 0.5) return r.pick(listed)
  return r.pick(AGENT_TYPE_NAMES)
}

/**
 * the shape of a helper's row, besides its type: its kind (a subagent or a teammate: both are helpers), whether it
 * is running or waiting, its nesting (top-level, under a parent the list does not hold, or under a top-level helper
 * of the list), and a tool call in progress. a nesting stays below every depth limit the tests use, unless a test
 * says otherwise.
 */
export type RowShape = {
  kind: AgentView['kind']
  status: 'running' | 'waiting'
  nesting: 'top-level' | 'under a parent outside the list' | 'under a helper'
  pendingTool?: PendingTool
}

const TOOL_NAMES = ['Bash', 'Read', 'Agent', 'WebFetch', 'mcp__notes__search'] as const

/** a tool call in progress: a name, at times a time limit, at times a background flag */
export function pendingToolOf(r: Random): PendingTool {
  const tool: PendingTool = { name: r.pick(TOOL_NAMES) }
  if (r.chance(0.6)) tool.timeoutMs = r.pick([1, 120_000, 600_000])
  if (r.chance(0.6)) tool.background = r.chance(0.5)
  return tool
}

export function rowShapeOf(r: Random): RowShape {
  const shape: RowShape = {
    kind: r.chance(0.6) ? 'local_agent' : 'in_process_teammate',
    status: r.chance(0.5) ? 'running' : 'waiting',
    nesting: r.pick(['top-level', 'top-level', 'under a parent outside the list', 'under a helper'] as const),
  }
  if (r.chance(0.4)) shape.pendingTool = pendingToolOf(r)
  return shape
}

/** the names of a shape, for the tests' checks that their cases covered every kind of row */
export function shapeKinds(shape: RowShape): string[] {
  return [
    shape.kind === 'local_agent' ? 'a subagent' : 'a teammate',
    shape.status,
    shape.nesting,
    shape.pendingTool === undefined ? 'no tool in progress' : 'a tool in progress',
  ]
}

export const ALL_SHAPE_KINDS = [
  'a subagent',
  'a teammate',
  'running',
  'waiting',
  'top-level',
  'under a parent outside the list',
  'under a helper',
  'no tool in progress',
  'a tool in progress',
]

/** the fields of a stop line for a helper's tool call in progress (docs/design.md, "The log") */
export function toolFields(tool: PendingTool | undefined): Partial<LogRecord> {
  if (tool === undefined) return {}
  return {
    pendingTool: tool.name,
    ...(tool.timeoutMs === undefined ? {} : { pendingTimeoutMs: tool.timeoutMs }),
    ...(tool.background === undefined ? {} : { pendingBackground: tool.background }),
  }
}

/** a stop line of rule 6, as the design gives it */
export function agentTypeLine(l: {
  id: string
  at: number
  gen: number
  agentType: string
  spent?: number
  model?: string
  tool?: PendingTool
}): LogRecord {
  return {
    v: 1,
    at: l.at,
    event: 'stop',
    session: SESSION,
    helper: l.id,
    gen: l.gen,
    model: l.model ?? MODEL,
    ttl: '5m',
    reason: 'agent-type',
    spent: l.spent ?? 0,
    ...toolFields(l.tool),
    agentType: l.agentType,
  }
}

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
  UnsharedEntry,
  UnsharedObservation,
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
  UnsharedEntry,
  UnsharedObservation,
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
  maxUnsharedPings: 2,
  unsharedForgetMs: 2592000000,
}

/** The prompt each ping sends. */
export const PING_PROMPT =
  'This is an automated keepalive check from the agent-keepalive plugin, not a task. ' +
  'Reply with the single word ok, and use no tools.'

// ---------------------------------------------------------------------------
// small helpers. the state is plain JSON, so a JSON round trip is a full copy:
// each exported function works on a copy and never touches its input.

const copyOf = <T>(x: T): T => JSON.parse(JSON.stringify(x), (key, value) => {
  if ((key === 'helpers' || key === 'pings') && value !== null && typeof value === 'object')
    return Object.assign(Object.create(null), value)
  return value
}) as T

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined

const requestOf = (row: AgentView): AgentView['lastRequest'] =>
  Number.isFinite(row.lastRequest?.at) ? row.lastRequest : undefined

/** adds a request start of one of the helper's pings to its memory, which keeps the 10 latest
 * starts, in ascending order, whatever order the list and the events give them in */
function remember(h: HelperState, at: number): void {
  const starts = h.pingStarts ?? []
  if (starts.includes(at)) return
  h.pingStarts = [...starts, at].sort((a, b) => a - b).slice(-10)
}

/** removes the keys that hold undefined, so a record carries only the fields it has */
function strip<T extends object>(o: T): T {
  const rec = o as Record<string, unknown>
  for (const k of Object.keys(rec)) if (rec[k] === undefined) delete rec[k]
  return o
}

const isActive = (status: AgentStatus): boolean => status === 'running' || status === 'waiting'
const isEnded = (status: AgentStatus): boolean => status === 'completed' || status === 'failed' || status === 'killed'

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** the list with the new sample added, keeping the last `n`, oldest first */
function withSample(list: readonly number[], value: number, n: number): number[] {
  const out = [...list, value]
  return out.slice(Math.max(0, out.length - n))
}

/** the first row of each id: the core reads one row per agent */
function rowsById(agents: readonly AgentView[]): Map<string, AgentView> {
  const rows = new Map<string, AgentView>()
  for (const a of agents) if (typeof a.id === 'string' && !rows.has(a.id)) rows.set(a.id, a)
  return rows
}

/** the request starts of this plugin's ping rows, by the helper they fork */
function pingRowStarts(agents: readonly AgentView[]): Map<string, Set<number>> {
  const starts = new Map<string, Set<number>>()
  for (const a of rowsById(agents).values()) {
    if (!a.own || a.parentId === undefined || requestOf(a) === undefined) continue
    const set = starts.get(a.parentId) ?? new Set<number>()
    set.add(requestOf(a)!.at)
    starts.set(a.parentId, set)
  }
  return starts
}

/** true for a row whose `startTime` is known and at or after `at` */
const startedAtOrAfter = (row: AgentView, at: number): boolean => Number.isFinite(row.startTime) && row.startTime! >= at

function findPing(state: CoreState, pingId: string): PingState | undefined {
  return Object.values(state.pings).find(p => p.pingId === pingId)
}

// ---------------------------------------------------------------------------
// calibration (docs/design.md, "Calibration")

const largest = (xs: readonly number[]): number => xs.reduce((a, b) => (b > a ? b : a), xs[0] ?? 0)

const worstDelayMs = (cal: Calibration, config: Config): number =>
  cal.delays.length > 0 ? largest(cal.delays) : config.defaultDelayMs

const worstLatenessMs = (cal: Calibration): number => largest(cal.lateness)

function calibrateLine(state: CoreState, at: number, reason: CalibrateReason, fromMs: number, pingAfterMs: number): LogRecord {
  return { v: 1, at, event: 'calibrate', session: state.session, reason, fromMs, pingAfterMs }
}

/** the delay rule, run after each new delay or lateness sample */
function applyDelayRule(state: CoreState, at: number, config: Config, logs: LogRecord[]): void {
  const cal = state.calibration
  const bound = config.ttlMs - config.safetyMs - worstDelayMs(cal, config) - config.tickMs - worstLatenessMs(cal)
  if (!(cal.pingAfterMs > bound)) return
  // the ping time only moves earlier: a stored value already below the minimum stays where it is
  const next = Math.min(cal.pingAfterMs, Math.max(bound, config.pingAfterMinMs))
  if (next === cal.pingAfterMs) return
  logs.push(calibrateLine(state, at, 'delay', cal.pingAfterMs, next))
  cal.pingAfterMs = next
}

/** a confirmed miss moves the ping time earlier by missStepMs */
function applyMiss(state: CoreState, at: number, config: Config, logs: LogRecord[]): void {
  const cal = state.calibration
  const next = Math.min(cal.pingAfterMs, Math.max(cal.pingAfterMs - config.missStepMs, config.pingAfterMinMs))
  if (next === cal.pingAfterMs) return
  logs.push(calibrateLine(state, at, 'miss', cal.pingAfterMs, next))
  cal.pingAfterMs = next
}

// ---------------------------------------------------------------------------
// the back-off (docs/design.md, "The ping time" and "A ping's outcome")

function startOrDoubleBackoff(state: CoreState, at: number, config: Config): void {
  const step = state.backoffMs > 0 ? state.backoffMs * 2 : config.backoffBaseMs
  state.backoffMs = Math.min(step, config.backoffMaxMs)
  state.backoffUntil = at + state.backoffMs
}

// ---------------------------------------------------------------------------
// log lines (docs/design.md, "The log")

function pendingFields(tool: PendingTool | undefined): Partial<LogRecord> {
  if (tool === undefined) return {}
  return { pendingTool: tool.name, pendingTimeoutMs: tool.timeoutMs, pendingBackground: tool.background }
}

/** a stop or skip line, written once per helper, generation and reason */
function onceLine(
  state: CoreState,
  h: HelperState,
  at: number,
  event: 'stop' | 'skip',
  reason: StopReason | SkipReason,
  tool: PendingTool | undefined,
  logs: LogRecord[],
): void {
  if (h.logged.includes(reason)) return
  h.logged.push(reason)
  logs.push(
    strip<LogRecord>({
      v: 1,
      at,
      event,
      session: state.session,
      helper: h.id,
      gen: h.gen,
      model: h.model,
      ttl: h.ttl,
      reason,
      spent: event === 'stop' ? h.spent : undefined,
      ...pendingFields(tool),
    }),
  )
}

/** how a ping stands to its helper: of its current generation, of an older one, or of a helper no longer known */
function standing(state: CoreState, ping: PingState): { helper?: HelperState; current: boolean; superseded: boolean } {
  const helper = own(state.helpers, ping.helperId)
  if (helper === undefined) return { current: false, superseded: false }
  const current = helper.gen === ping.gen
  return { helper, current, superseded: !current }
}

/** the fields every ping line has; `spent` is the current generation's, after this ping's cost */
function pingLine(state: CoreState, ping: PingState, at: number, pingAfterMs: number, more: Partial<LogRecord>): LogRecord {
  const { helper, current, superseded } = standing(state, ping)
  return strip<LogRecord>({
    v: 1,
    at,
    event: 'ping',
    session: state.session,
    helper: ping.helperId,
    gen: ping.gen,
    model: ping.model,
    ttl: ping.ttl,
    ping: ping.pingId,
    launchAt: ping.launchAt,
    latenessMs: ping.latenessMs,
    ...more,
    spent: current ? helper?.spent : undefined,
    superseded: superseded ? true : undefined,
    pingAfterMs,
    ...pendingFields(ping.pendingTool),
  })
}

function failedLine(state: CoreState, ping: PingState, at: number, reason: FailReason): LogRecord {
  return pingLine(state, ping, at, state.calibration.pingAfterMs, { outcome: 'failed', reason })
}

// ---------------------------------------------------------------------------
// the terms (docs/design.md, "Terms" and "A ping's outcome")

export function classify(usage: Usage | null): Outcome {
  if (usage === null) return 'unknown'
  const x = exactCounts(usage)
  if (x !== undefined) {
    if (x.r + x.w === 0n) return 'uncached'
    // R >= 0.9 * P and W >= 0.5 * P
    if (x.r * 10n >= x.p * 9n) return 'reused'
    if (x.w * 2n >= x.p) return 'rewritten'
    return 'partly'
  }
  // a count that is not a safe non-negative integer keeps the number form
  const r = usage.cache_read_input_tokens
  const w = usage.cache_creation_input_tokens
  const p = r + w + usage.input_tokens
  if (r + w === 0) return 'uncached'
  if (r * 10 >= p * 9) return 'reused'
  if (w * 2 >= p) return 'rewritten'
  return 'partly'
}

/** the cache-read prices that differ from the standard one, in units of one uncached input token (the ratios of the
 * published price list). a digit after the version is a date (claude-fable-5-20260609 is 5.0), not a match */
const READ_PRICES: readonly (readonly [RegExp, number])[] = [
  [/(?:fable|mythos)-5-[12](?!\d)/, 0.025],
  [/(?:opus|sonnet)-5-[56](?!\d)/, 0.05],
]
const STANDARD_READ_PRICE = 0.1

export function readPrice(model: string): number {
  if (typeof model !== 'string') return STANDARD_READ_PRICE
  return READ_PRICES.find(([id]) => id.test(model))?.[1] ?? STANDARD_READ_PRICE
}

export function weightedCost(usage: Usage): number {
  const w5m = usage.ephemeral_5m_input_tokens ?? 0
  const w1h = usage.ephemeral_1h_input_tokens ?? 0
  // the part of the write the usage does not split is priced as a five-minute write
  const rest = Math.max(0, usage.cache_creation_input_tokens - w5m - w1h)
  return (
    usage.input_tokens +
    1.25 * (w5m + rest) +
    2 * w1h +
    readPrice(usage.model) * usage.cache_read_input_tokens +
    5 * usage.output_tokens
  )
}

const prefixOf = (usage: Usage): number => usage.cache_read_input_tokens + usage.cache_creation_input_tokens + usage.input_tokens

/** the counts R, W and P as exact integers, when R, W and I are each a safe non-negative integer (as the engine gives
 * them): their sums and products can pass 2^53, where a number rounds. undefined for any other count */
function exactCounts(usage: Usage): { r: bigint; w: bigint; p: bigint } | undefined {
  const { cache_read_input_tokens: r, cache_creation_input_tokens: w, input_tokens: i } = usage
  if (![r, w, i].every(n => Number.isSafeInteger(n) && n >= 0)) return undefined
  return { r: BigInt(r), w: BigInt(w), p: BigInt(r) + BigInt(w) + BigInt(i) }
}

/** R < 0.1 * P, in integers 10 * R < P: a rewritten ping under this line counts as reading nothing (Calibration) */
function readUnderTenth(usage: Usage): boolean {
  const x = exactCounts(usage)
  return x !== undefined ? 10n * x.r < x.p : 10 * usage.cache_read_input_tokens < prefixOf(usage)
}

/** W >= 0.1 * P, in integers 10 * W >= P: a large write (A ping's outcome) */
function largeWrite(usage: Usage): boolean {
  const x = exactCounts(usage)
  return x !== undefined ? x.w * 10n >= x.p : usage.cache_creation_input_tokens * 10 >= prefixOf(usage)
}

// ---------------------------------------------------------------------------
// the state

/** a list of entries as a ping's result reads it: a list that is not an array counts as empty, and a malformed
 * entry or observation (the checks of mergeUnshared, without its expiry, cut or order) is left out. a list resumed
 * with the state reaches a result before the first tick merges it. a well-formed list comes back as it is */
function wellFormed(list: unknown): UnsharedEntry[] {
  if (!Array.isArray(list)) return []
  const isObservation = (o: unknown): boolean => {
    const v = o as UnsharedObservation | null
    return v !== null && typeof v === 'object' && typeof v.id === 'string' && v.id !== '' && Number.isFinite(v.at) && typeof v.zero === 'boolean'
  }
  const isEntry = (e: unknown): e is UnsharedEntry => {
    const v = e as UnsharedEntry | null
    return v !== null && typeof v === 'object' && typeof v.project === 'string' && typeof v.type === 'string' && Array.isArray(v.seen)
  }
  if (list.every(e => isEntry(e) && e.seen.every(isObservation))) return list as UnsharedEntry[]
  return list.filter(isEntry).map(e => (e.seen.every(isObservation) ? e : { ...e, seen: e.seen.filter(isObservation) }))
}

/** Union immutable ping observations, expiring each before taking the latest results. */
export function mergeUnshared(own: readonly UnsharedEntry[] | undefined, other: readonly UnsharedEntry[] | undefined, { now, config }: { now: number; config: Config }): UnsharedEntry[] {
  const entries = new Map<string, Map<string, UnsharedObservation>>()
  for (const list of [own, other]) {
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (entry === null || typeof entry !== 'object' || typeof entry.project !== 'string' || typeof entry.type !== 'string' || !Array.isArray(entry.seen)) continue
      for (const observation of entry.seen) {
        if (observation === null || typeof observation !== 'object' || typeof observation.id !== 'string' || observation.id === '' ||
          !Number.isFinite(observation.at) || typeof observation.zero !== 'boolean' || now - observation.at > config.unsharedForgetMs) continue
        let seen = entries.get(JSON.stringify([entry.project, entry.type]))
        if (seen === undefined) { seen = new Map(); entries.set(JSON.stringify([entry.project, entry.type]), seen) }
        if (!seen.has(observation.id)) seen.set(observation.id, { id: observation.id, at: observation.at, zero: observation.zero })
      }
    }
  }
  return [...entries].map(([key, seen]) => {
    const [project, type] = JSON.parse(key) as [string, string]
    return { project, type, seen: [...seen.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(-config.maxUnsharedPings) }
  }).sort((a, b) => byString(a.project, b.project) || byString(a.type, b.type))
}

const unshared = (entry: UnsharedEntry, config: Config): boolean => entry.seen.length === config.maxUnsharedPings && entry.seen.every(o => o.zero)

export function initialState(session: string, calibration?: Calibration, config: Config = DEFAULT_CONFIG): CoreState {
  return {
    v: 1,
    session,
    unsharedMarked: [],
    helpers: Object.create(null),
    pings: Object.create(null),
    calibration: calibration !== undefined ? copyOf(calibration) : { pingAfterMs: config.pingAfterStartMs, delays: [], lateness: [] },
    backoffUntil: 0,
    backoffMs: 0,
    nextKey: 0,
  }
}

/** a helper's state at the start of a generation; the permanent mark, the launch failures and the
 * project the core first saw the helper in carry over. `project` is the core's project, for a helper
 * seen for the first time */
function startGeneration(row: AgentView, request: NonNullable<AgentView['lastRequest']>, before: HelperState | undefined, project: string | undefined): HelperState {
  return strip<HelperState>({
    id: row.id,
    type: row.type,
    project: before !== undefined ? before.project : project,
    gen: request.at,
    base: request.at,
    model: request.model,
    ttl: request.cacheTtl,
    spent: 0,
    pings: 0,
    permanent: before?.permanent,
    launchFailures: before?.launchFailures ?? 0,
    warm: false,
    logged: [],
  })
}

/** depth along parentId in the list: 1 with no parent, 2 under a parent not in the list */
function depthOf(id: string, rows: Map<string, AgentView>): number {
  let depth = 1
  let row = rows.get(id)
  const seen = new Set<string>([id])
  while (row?.parentId !== undefined) {
    depth++
    const parent = rows.get(row.parentId)
    // a parent not in the list ends the count; so does a loop in malformed input
    if (parent === undefined || seen.has(parent.id)) break
    seen.add(parent.id)
    row = parent
  }
  return depth
}

// ---------------------------------------------------------------------------
// the tick (docs/design.md, "Order within a tick")

export function tick(state: CoreState, input: TickInput): TickOutput {
  const { now, agents, depthLimit, config } = input
  const s = copyOf(state)
  if (input.project !== undefined) s.project = input.project
  const calibrateLogs: LogRecord[] = []
  const deadlineLogs: LogRecord[] = []
  const helperLogs: LogRecord[] = []
  const launches: Launch[] = []
  const stops: string[] = []

  // 1. the tick's lateness
  let latenessMs = 0
  if (s.lastTickAt !== undefined) {
    latenessMs = Math.max(0, now - s.lastTickAt - config.tickMs)
    if (latenessMs <= config.jumpMs) {
      s.calibration.lateness = withSample(s.calibration.lateness, latenessMs, config.samples)
      applyDelayRule(s, now, config, calibrateLogs)
    }
  }
  s.lastTickAt = now
  if (s.calibration.unshared !== undefined) {
    s.calibration.unshared = mergeUnshared(s.calibration.unshared, undefined, { now, config })
  }

  const marked = (s.calibration.unshared ?? []).filter(entry => s.project !== undefined && entry.project === s.project && unshared(entry, config)).map(entry => entry.type).sort(byString)
  // a resumed list that is not a list of strings counts as empty
  const before = Array.isArray(s.unsharedMarked) && s.unsharedMarked.every(type => typeof type === 'string') ? s.unsharedMarked : []
  for (const type of [...new Set([...before, ...marked])].sort(byString)) {
    if (before.includes(type) === marked.includes(type)) continue
    calibrateLogs.push({ ...calibrateLine(s, now, marked.includes(type) ? 'unshared' : 'unshared-end', s.calibration.pingAfterMs, s.calibration.pingAfterMs), agentType: type })
  }
  s.unsharedMarked = marked

  // a ping with no id yet takes the id of an own row of its helper that no ping holds and that
  // started at or after its launch: the row of an earlier ping started before it. the lowest id first
  const rows = rowsById(agents)
  for (const ping of Object.values(s.pings)) {
    if (ping.pingId !== undefined) continue
    const row = [...rows.values()]
      .filter(a => a.own && a.parentId === ping.helperId && startedAtOrAfter(a, ping.launchAt) && findPing(s, a.id) === undefined)
      .sort((a, b) => byString(a.id, b.id))[0]
    if (row !== undefined) {
      ping.pingId = row.id
      const h = own(s.helpers, ping.helperId)
      if (h !== undefined) h.launchFailures = 0
    }
  }

  // 2. the deadlines of the pings in flight
  const inFlight = Object.values(s.pings).sort(
    (a, b) => byString(a.helperId, b.helperId) || a.launchAt - b.launchAt || byString(a.key, b.key),
  )
  let deadlineFailed = false
  for (const ping of inFlight) {
    if (now < ping.launchAt + config.deadlineMs) continue
    if (ping.pingId !== undefined) stops.push(ping.pingId)
    if (!ping.measured) {
      deadlineLogs.push(failedLine(s, ping, now, 'deadline'))
      deadlineFailed = true
    }
    delete s.pings[ping.key]
  }
  if (deadlineFailed) startOrDoubleBackoff(s, now, config)

  // 3. each helper's generation, eligibility and marks, in ascending order of id
  const pingStarts = pingRowStarts(agents)
  for (const id of Object.keys(s.helpers)) {
    const row = rows.get(id)
    if (row === undefined || row.own || isEnded(row.status)) delete s.helpers[id]
  }
  const firstSeen: Record<string, string | null> = Object.create(null)
  if (s.firstSeen !== null && typeof s.firstSeen === 'object' && !Array.isArray(s.firstSeen)) {
    for (const [id, project] of Object.entries(s.firstSeen)) {
      const row = rows.get(id)
      if ((typeof project === 'string' || project === null) && row !== undefined && !row.own && !isEnded(row.status) && own(s.helpers, id) === undefined) firstSeen[id] = project
    }
  }
  s.firstSeen = firstSeen
  const busy = new Set(Object.values(s.pings).map(p => p.helperId))
  const due: { h: HelperState; row: AgentView; latest: number }[] = []
  const ids = [...rows.keys()].filter(id => !rows.get(id)!.own).sort(byString)
  for (const id of ids) {
    const row = rows.get(id)!
    if (isEnded(row.status)) continue
    const request = requestOf(row)
    let h = own(s.helpers, id)
    if (h === undefined && own(firstSeen, id) === undefined) firstSeen[id] = input.firstTick ? null : s.project ?? null
    const listed = pingStarts.get(id) ?? new Set<number>()
    if (request !== undefined) {
      if (h === undefined) {
        h = s.helpers[id] = startGeneration(row, request, undefined, firstSeen[id] ?? undefined)
        delete firstSeen[id]
      }
      // a request of a listed own ping row of the helper, or of one the memory still holds, is no new generation
      else if (request.at !== h.gen && !listed.has(request.at) && !(h.pingStarts ?? []).includes(request.at)) {
        h = s.helpers[id] = startGeneration(row, request, h, s.project)
      }
    }
    if (h === undefined) continue
    h.type = row.type
    for (const at of listed) remember(h, at)

    // rules 1 to 3 are silent; rules 4 and 5 log a stop line
    if (!isActive(row.status) || request?.cacheTtl !== '5m') continue
    if (depthOf(id, rows) >= depthLimit) {
      onceLine(s, h, now, 'stop', 'depth', row.pendingTool, helperLogs)
      continue
    }
    if (h.permanent !== undefined) {
      onceLine(s, h, now, 'stop', h.permanent, row.pendingTool, helperLogs)
      continue
    }

    if (row.type !== undefined && s.calibration.unshared?.some(entry => s.project !== undefined && entry.project === s.project && entry.type === row.type && unshared(entry, config))) {
      onceLine(s, h, now, 'stop', 'unshared', row.pendingTool, helperLogs)
      continue
    }

    // the ping time: not while a ping of this helper is in flight, nor once the generation has a mark
    if (busy.has(id) || h.mark !== undefined) continue
    const dueAt = h.base + s.calibration.pingAfterMs
    const latest = h.base + config.ttlMs - config.safetyMs - worstDelayMs(s.calibration, config)
    if (now < dueAt) continue
    if (now > latest) {
      h.mark = 'cold'
      onceLine(s, h, now, 'stop', 'cold', row.pendingTool, helperLogs)
      continue
    }
    // the give-up point, once a ping of this generation measured the prefix; never for the first ping
    if (h.pings > 0 && h.prefix !== undefined && h.spent >= (1.25 - readPrice(h.model ?? '')) * h.prefix) {
      h.mark = 'exhausted'
      onceLine(s, h, now, 'stop', 'exhausted', row.pendingTool, helperLogs)
      continue
    }
    due.push({ h, row, latest })
  }

  // 4. the due pings launch, nearest latest first, then by id: the back-off first, then a slot
  due.sort((a, b) => a.latest - b.latest || byString(a.h.id, b.h.id))
  let taken = Object.keys(s.pings).length
  for (const { h, row } of due) {
    if (now < s.backoffUntil) {
      onceLine(s, h, now, 'skip', 'backoff', row.pendingTool, helperLogs)
      continue
    }
    if (taken >= config.maxInFlight) {
      onceLine(s, h, now, 'skip', 'no-slot', row.pendingTool, helperLogs)
      continue
    }
    const key = `launch-${s.nextKey}`
    s.nextKey++
    s.pings[key] = strip<PingState>({
      key,
      helperId: h.id,
      project: s.project,
      helperProject: h.project,
      type: h.type,
      gen: h.gen,
      base: h.base,
      model: h.model,
      ttl: h.ttl,
      launchAt: now,
      latenessMs,
      measured: false,
      logged: false,
      pendingTool: row.pendingTool !== undefined ? copyOf(row.pendingTool) : undefined,
    })
    h.pings++
    taken++
    launches.push(strip<Launch>({ key, helperId: h.id, effort: row.lastRequest?.effort }))
  }

  // the lines of the helpers come in ascending order of id (the sort is stable)
  helperLogs.sort((a, b) => byString(a.helper ?? '', b.helper ?? ''))
  return { state: s, launches, stops, logs: [...calibrateLogs, ...deadlineLogs, ...helperLogs] }
}

// ---------------------------------------------------------------------------
// a ping's life (docs/design.md, "A ping's life" and "A ping's outcome")

export function launched(state: CoreState, input: { key: string; pingId: string; at: number; config: Config }): Logged {
  const s = copyOf(state)
  const ping = own(s.pings, input.key)
  if (ping !== undefined && ping.pingId === undefined && findPing(s, input.pingId) === undefined) {
    ping.pingId = input.pingId
    const h = own(s.helpers, ping.helperId)
    if (h !== undefined) h.launchFailures = 0
  }
  return { state: s, logs: [] }
}

export function launchFailed(
  state: CoreState,
  input: { key: string; reason: 'launch-denied' | 'launch-error'; at: number; config: Config },
): Logged {
  const { key, reason, at, config } = input
  const s = copyOf(state)
  const ping = own(s.pings, key)
  if (ping === undefined) return { state: s, logs: [] }
  delete s.pings[key]
  // a launch failure is a fact about the helper itself: it counts in any generation
  const helper = own(s.helpers, ping.helperId)
  if (helper !== undefined) {
    helper.launchFailures++
    if (helper.launchFailures >= config.maxLaunchFailures && helper.permanent === undefined) helper.permanent = 'unforkable'
  }
  const line = failedLine(s, ping, at, reason)
  startOrDoubleBackoff(s, at, config)
  return { state: s, logs: [line] }
}

export function stepStarted(
  state: CoreState,
  input: { pingId: string; index: number; at: number },
): { state: CoreState; answer: 'pass' | 'end' } {
  const s = copyOf(state)
  const ping = findPing(s, input.pingId)
  const answer = input.index === 0 && (ping === undefined || (!ping.measured && ping.requestAt === undefined)) ? 'pass' : 'end'
  if (ping !== undefined && answer === 'pass') {
    ping.requestAt = input.at
    const h = own(s.helpers, ping.helperId)
    if (h !== undefined && h.gen === ping.gen) remember(h, input.at)
  }
  return { state: s, answer }
}

export function stepFinished(
  state: CoreState,
  input: { pingId: string; index: number; at: number; usage: Usage | null; serverToolUses: number; config: Config },
): Logged {
  const { pingId, index, at, usage, serverToolUses, config } = input
  const s = copyOf(state)
  const ping = index === 0 ? findPing(s, pingId) : undefined
  if (ping === undefined || ping.measured || at >= ping.launchAt + config.deadlineMs) return { state: s, logs: [] }

  // with no step start seen, the result's own time is the best known first-step time
  const requestAt = ping.requestAt ?? at
  ping.requestAt = requestAt
  ping.measured = true
  ping.logged = true

  const outcome = classify(usage)
  const cost = usage !== null ? weightedCost(usage) : 0
  const prefix = usage !== null ? prefixOf(usage) : undefined
  const pingAfterMs = s.calibration.pingAfterMs

  // calibration learns from every ping: the delay rule first, then a confirmed miss
  const calibrateLogs: LogRecord[] = []
  const delayMs = Math.max(0, requestAt - ping.launchAt)
  s.calibration.delays = withSample(s.calibration.delays, delayMs, config.samples)
  applyDelayRule(s, at, config, calibrateLogs)
  const miss = outcome === 'rewritten' && requestAt > ping.base + config.ttlMs - config.lateToleranceMs
  if (miss) applyMiss(s, at, config, calibrateLogs)

  const { helper, current } = standing(s, ping)
  // a server-side tool is a fact about the helper itself: it counts in any generation
  if (helper !== undefined && serverToolUses > 0 && helper.permanent === undefined) helper.permanent = 'server-tools'

  const stopLogs: LogRecord[] = []
  // only a ping of a helper first seen in the ping's own project says something about that project
  if (ping.project !== undefined && ping.helperProject === ping.project && ping.type !== undefined && (outcome === 'reused' || (current && outcome === 'rewritten' && !miss && usage !== null && readUnderTenth(usage)))) {
    const entries = wellFormed(s.calibration.unshared)
    const before = entries.find(one => one.project === ping.project && one.type === ping.type)
    if (!before?.seen.some(o => o.id === pingId)) {
      const seen = [...(before?.seen ?? []), { id: pingId, at, zero: outcome !== 'reused' }]
        .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(-config.maxUnsharedPings)
      const entry = { project: ping.project, type: ping.type, seen }
      s.calibration.unshared = [...entries.filter(one => one.project !== ping.project || one.type !== ping.type), entry].sort((a, b) => byString(a.project, b.project) || byString(a.type, b.type))
    }
  }

  if (helper !== undefined && current) {
    remember(helper, requestAt)
    helper.spent += cost
    if (prefix !== undefined) helper.prefix = prefix
    if (outcome === 'reused') {
      helper.base = requestAt
      helper.warm = true
      helper.launchFailures = 0
      s.backoffMs = 0
      s.backoffUntil = 0
    } else if (miss) {
      // the ping wrote the prefix again
      helper.base = requestAt
    } else if (
      (outcome === 'rewritten' || outcome === 'partly') &&
      usage !== null &&
      largeWrite(usage) &&
      helper.mark === undefined
    ) {
      helper.mark = 'suspended'
      onceLine(s, helper, at, 'stop', 'suspended', ping.pendingTool, stopLogs)
    }
  }

  const line = pingLine(s, ping, at, pingAfterMs, {
    requestAt,
    delayMs,
    read: usage?.cache_read_input_tokens,
    write: usage?.cache_creation_input_tokens,
    write5m: usage?.ephemeral_5m_input_tokens,
    write1h: usage?.ephemeral_1h_input_tokens,
    input: usage?.input_tokens,
    output: usage?.output_tokens,
    cost,
    prefix,
    outcome,
  })
  return { state: s, logs: [line, ...calibrateLogs, ...stopLogs] }
}

export function pingEnded(
  state: CoreState,
  input: { pingId: string; status: 'completed' | 'failed' | 'stopped'; at: number; config: Config },
): Logged {
  const { pingId, at, config } = input
  const s = copyOf(state)
  const ping = findPing(s, pingId)
  if (ping === undefined) return { state: s, logs: [] }
  delete s.pings[ping.key]
  if (ping.measured) return { state: s, logs: [] }
  // no first-step result: failed, early unless its deadline had already passed
  const reason: FailReason = at >= ping.launchAt + config.deadlineMs ? 'deadline' : 'ended-early'
  const line = failedLine(s, ping, at, reason)
  startOrDoubleBackoff(s, at, config)
  return { state: s, logs: [line] }
}

// ---------------------------------------------------------------------------
// the status line (docs/design.md, "The status line" and "Edge cases")

export function warmCount(state: CoreState, input: { now: number; agents: readonly AgentView[]; config: Config }): number {
  const { now, agents, config } = input
  const pingStarts = pingRowStarts(agents)
  let n = 0
  for (const row of rowsById(agents).values()) {
    if (row.own || !isActive(row.status) || requestOf(row) === undefined) continue
    const h = own(state.helpers, row.id)
    if (row.type !== undefined && state.calibration.unshared?.some(entry => state.project !== undefined && entry.project === state.project && entry.type === row.type && unshared(entry, config))) continue
    if (h === undefined || !h.warm || !(now < h.base + config.ttlMs)) continue
    const at = requestOf(row)!.at
    // the row shows the current generation, or a request of one of the helper's own pings:
    // the base after a ping that reused or rewrote the prefix, a ping in flight, or a ping row in the list
    const known =
      at === h.gen ||
      (h.pingStarts ?? []).includes(at) ||
      at === h.base ||
      (pingStarts.get(row.id)?.has(at) ?? false) ||
      Object.values(state.pings).some(p => p.helperId === row.id && p.requestAt === at)
    if (known) n++
  }
  return n
}

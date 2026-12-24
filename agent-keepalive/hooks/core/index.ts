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
  PingResult,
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
  Sums,
  Baseline,
  Kept,
  WaitState,
} from '../../types'

export type {
  Ttl,
  AgentStatus,
  PendingTool,
  AgentView,
  Usage,
  PingResult,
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
  Sums,
  Baseline,
  Kept,
  WaitState,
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
  maxUnsharedPings: 2,
  unsharedForgetMs: 2592000000,
}

/** The prompt each ping sends. */
export const PING_PROMPT =
  'This is an automated keepalive check from the agent-keepalive plugin, not a task. ' +
  'Reply with the single word ok, and use no tools.'

/** The first Claude Code version the plugin runs on. */
export const MIN_VERSION = '2.1.339'

/** the three numbers a version starts with. what follows a release number (`-dev`) is ignored */
function numbersOf(version: unknown): number[] | undefined {
  const match = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)(?![\w.])/.exec(version) : null
  return match?.slice(1).map(Number)
}

/** whether a Claude Code version is `MIN_VERSION` or later; false for one that cannot be read */
export function isSupported(version: unknown): boolean {
  const numbers = numbersOf(version)
  if (numbers === undefined) return false
  const least = numbersOf(MIN_VERSION)!
  const i = numbers.findIndex((n, k) => n !== least[k])
  return i === -1 || numbers[i]! > least[i]!
}

// ---------------------------------------------------------------------------
// small helpers. the state is plain JSON, so a JSON round trip is a full copy:
// each exported function works on a copy and never touches its input.

const copyOf = <T>(x: T): T => JSON.parse(JSON.stringify(x), (key, value) => {
  if ((key === 'helpers' || key === 'pings' || key === 'waits' || key === 'ended') && value !== null && typeof value === 'object')
    return Object.assign(Object.create(null), value)
  return value
}) as T

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined

const requestOf = (row: AgentView): AgentView['lastRequest'] =>
  Number.isFinite(row.lastRequest?.at) ? row.lastRequest : undefined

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

/** the pings in flight, in ascending order of helper id: a helper has at most one */
const pingsByHelper = (state: CoreState): PingState[] => Object.values(state.pings).sort((a, b) => byString(a.helperId, b.helperId))

const deadlineOf = (ping: PingState, config: Config): number => ping.launchAt + config.deadlineMs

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
    ping: ping.id,
    launchAt: ping.launchAt,
    latenessMs: ping.latenessMs,
    ...more,
    spent: current ? helper?.spent : undefined,
    superseded: superseded ? true : undefined,
    pingAfterMs,
    ...pendingFields(ping.pendingTool),
  })
}

function failedLine(state: CoreState, ping: PingState, at: number, reason: FailReason, more: Partial<LogRecord> = {}): LogRecord {
  return pingLine(state, ping, at, state.calibration.pingAfterMs, { ...more, outcome: 'failed', reason })
}

// ---------------------------------------------------------------------------
// the terms (docs/design.md, "Terms" and "A ping's outcome")

export function classify(usage: Usage): Outcome {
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

export function readPrice(model: string | undefined): number {
  if (typeof model !== 'string') return STANDARD_READ_PRICE
  return READ_PRICES.find(([id]) => id.test(model))?.[1] ?? STANDARD_READ_PRICE
}

/** a ping's usage does not split its write by cache lifetime: each write is priced as a five-minute write */
export function weightedCost(usage: Usage, model: string | undefined): number {
  return (
    usage.input_tokens +
    1.25 * usage.cache_creation_input_tokens +
    readPrice(model) * usage.cache_read_input_tokens +
    5 * usage.output_tokens
  )
}

// every price is a whole number of fortieths, so two weighted sums compare exactly in these units
const fortieths = (weighted: number): number => Math.round(weighted * 40)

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
// waits and what became of them (docs/design.md, "What the pings saved")

/** the input counts of the requests to `model`, the one that the helper's own go to: a web tool asks another one for
 * its summary. undefined when the list gives none, or one that cannot be read or names no model: half a sum would
 * pass for a smaller growth */
export function sumsOf(entries: unknown, model: string | undefined): Sums | undefined {
  if (!Array.isArray(entries) || entries.length === 0 || model === undefined) return undefined
  const sums: Sums = { read: 0, write: 0, input: 0 }
  for (const entry of entries) {
    const counts = countsOf(entry)
    if (counts === undefined || typeof entry.model !== 'string') return undefined
    if (entry.model !== model) {
      // a helper's own request always uses the cache, so one that does not is a tool's
      if (counts.cache_read_input_tokens + counts.cache_creation_input_tokens > 0) sums.hasOthers = true
      continue
    }
    sums.read += counts.cache_read_input_tokens
    sums.write += counts.cache_creation_input_tokens
    sums.input += counts.input_tokens
  }
  return sums
}

const growthOf = (from: Sums, to: Sums): Sums => ({ read: to.read - from.read, write: to.write - from.write, input: to.input - from.input })

const sizeOf = (growth: Sums): number => growth.read + growth.write + growth.input
/** n >= 0.9 * of */
const isMostOf = (n: number, of: number): boolean => n * 10 >= of * 9

/** a request of the helper holds the whole prefix again: a smaller growth has none in it, only other requests that the
 * list counts */
const holdsPrefix = (prefix: number, growth: Sums): boolean =>
  prefix > 0 && growth.read >= 0 && growth.write >= 0 && growth.input >= 0 && isMostOf(sizeOf(growth), prefix)

/** a return holds the waiting request, the answer to it (`tokens` are the two) and something new. a growth that is not
 * larger is the waiting request itself: the list takes a request in only when its response ended */
export function holdsReturn(prefix: number, tokens: number, growth: Sums): boolean {
  return holdsPrefix(prefix, growth) && sizeOf(growth) > tokens
}

/** what the first request of a growth read back of the prefix lies between `low` and `high`. a prompt only grows, a
 * later request reads all that the one before it sent, and nothing that was in the cache is written again
 * (docs/design.md, "What became of the cache"). `keptTokens`: what was surely kept */
export function keptOf(
  ping: { prefix: number; pingRead: number; isPart: boolean },
  growth: Sums,
): { kept: 'whole' | 'part' | 'lost' | 'unknown'; keptTokens?: number } {
  const { prefix, pingRead, isPart } = ping
  const { read, write, input } = growth
  // at most so many requests can hold the prefix, and after the return each reads it
  const count = Math.floor((sizeOf(growth) * 10) / (prefix * 9))
  const isOne = count < 2
  // the last prompt is no smaller than the mean one, and all of it that a request before it did not read back was
  // written by that request or since
  const low = Math.min(prefix, isOne ? read : Math.max(0, sizeOf(growth) / count - write - input))
  // more than the prefix was read, so a second request took at least nine tenths of it
  const high = !isOne && read > prefix ? read - (prefix * 9) / 10 : read
  if (isMostOf(low, prefix)) return { kept: 'whole', keptTokens: Math.floor(low) }
  if (isPart && isMostOf(low, pingRead)) return { kept: 'part', keptTokens: Math.floor(Math.min(low, pingRead)) }
  const isLost = !isMostOf(high, prefix) && !(isPart && isMostOf(high, pingRead))
  return { kept: isLost ? 'lost' : 'unknown' }
}

/** a list request shows only once the API begins to answer it: up to this long after it was sent (seen: 9 seconds) */
export const SHOWN_LATE_MS = 10_000

const waitId = (helper: string, gen: number): string => `${helper}@${gen}`
const waitsOf = (state: CoreState): WaitState[] =>
  Object.values(state.waits ?? {}).sort((a, b) => byString(a.helper, b.helper) || a.gen - b.gen)
/** what the wait's sums grew by, once a ping measured the prefix */
const growthIn = (w: WaitState): Sums | undefined =>
  w.prefix !== undefined && w.base !== undefined && w.after !== undefined ? growthOf(w.base, w.after) : undefined
/** whether the wait's sums have its return in them */
const hasReturn = (w: WaitState): boolean => {
  const growth = growthIn(w)
  return growth !== undefined && holdsReturn(w.prefix!, w.base!.tokens, growth)
}
/** whether the waiting request itself is all that they took in */
const hasItselfOnly = (w: WaitState): boolean => {
  const growth = growthIn(w)
  return growth !== undefined && holdsPrefix(w.prefix!, growth) && sizeOf(growth) <= w.base!.tokens
}
/** whether nothing at all came after the wait's sums */
const hasNothing = (w: WaitState): boolean => {
  const growth = growthIn(w)
  return growth !== undefined && growth.read === 0 && growth.write === 0 && growth.input === 0
}

/** whether this request was the last one of a run that ended: then its response ended too, and the list's sums have it */
const isRunOver = (state: CoreState, helperId: string, gen: number): boolean =>
  state.ended !== undefined && own(state.ended, helperId) === gen

/** the sums of a helper that waits, for the model whose cache the pings keep. without `tokenCount` its own request
 * could pass for its return */
function baselineOf(state: CoreState, row: AgentView, gen: number, model: string | undefined): Baseline | undefined {
  if (row.sums === undefined || row.tokenCount === undefined || row.lastRequest?.model !== model) return undefined
  return { ...row.sums, tokens: isRunOver(state, row.id, gen) ? 0 : row.tokenCount }
}

/** a generation's wait begins at its first launch: a ping that never ran leaves no line */
function openWait(state: CoreState, h: HelperState, row: AgentView, now: number): void {
  const waits = (state.waits ??= Object.create(null) as Record<string, WaitState>)
  const id = waitId(h.id, h.gen)
  if (own(waits, id) !== undefined) return
  waits[id] = strip<WaitState>({ id, helper: h.id, gen: h.gen, model: h.model, ttl: h.ttl, first: h.first, ran: 0, spent: 0, base: baselineOf(state, row, h.gen, h.model), seenAt: now })
}

/** what a tick's list says of each wait: its sums before the return and after it */
function readWaits(state: CoreState, now: number, rows: ReadonlyMap<string, AgentView>): void {
  for (const w of waitsOf(state)) {
    const row = rows.get(w.helper)
    if (row === undefined || isEnded(row.status)) {
      // the end of a helper says more than the list: it has until the next tick to be heard
      if (w.gone) w.over = w.done = true
      else w.gone = true
      continue
    }
    delete w.gone
    const request = requestOf(row)
    // a wait that is done takes no more: a list can name a helper after its end, without its last request
    if (request === undefined || w.done) continue
    if (request.at === w.gen && !w.over) {
      // while the helper waits, no reading has the next request in it
      w.base = baselineOf(state, row, w.gen, w.model)
      w.seenAt = now
      strip(w)
      continue
    }
    if (!w.over) {
      w.over = true
      w.nextAt = request.at
    } else if (w.nextAt !== undefined && request.at > w.nextAt) {
      // a later request began, so the return's response ended: the sums have it
      w.done = true
    }
    if (hasReturn(w)) continue
    if (request.model !== w.model) {
      // from here the sums are another model's, and so is the cache
      w.done = true
      continue
    }
    w.after = row.sums
    // the waiting request's response ended only now, or this is a return that is smaller: the sums cannot tell
    if (hasItselfOnly(w)) w.isUnsure = true
    strip(w)
  }
}

/** the waits with a ping in flight. their lines wait for it: its cost and its prefix belong to them */
const waitsInFlight = (state: CoreState): Set<string> => new Set(Object.values(state.pings).map(p => waitId(p.helperId, p.gen)))

/** the `return` line of each wait that is over and has its counts, but for those `held` */
function closeWaits(state: CoreState, at: number, logs: LogRecord[], held = waitsInFlight(state)): void {
  for (const w of waitsOf(state)) {
    if (!w.over || held.has(w.id)) continue
    if (w.ran > 0) {
      // more readings cannot help without the sums before the return
      if (!w.done && !hasReturn(w) && w.base !== undefined) continue
      const growth = hasReturn(w) ? growthIn(w) : undefined
      const isNone = w.isLast === true && (hasNothing(w) || hasItselfOnly(w))
      const judged: { kept: Kept; keptTokens?: number } =
        growth !== undefined
          ? keptOf({ prefix: w.prefix!, pingRead: w.pingRead!, isPart: w.isPart === true }, growth)
          : { kept: isNone ? 'none' : 'unknown' }
      // what was kept holds for the waiting request and for the return, whichever the growth begins with. what was
      // not read can be the waiting request's
      const { kept, keptTokens } = judged.kept === 'lost' && w.isUnsure ? { kept: 'unknown' as const } : judged
      logs.push(
        strip<LogRecord>({
          v: 1,
          at,
          event: 'return',
          session: state.session,
          helper: w.helper,
          gen: w.gen,
          model: w.model,
          ttl: w.ttl,
          nextAt: isNone ? undefined : w.nextAt,
          pings: w.ran,
          spent: w.spent,
          prefix: w.prefix,
          read: growth?.read,
          write: growth?.write,
          input: growth?.input,
          kept,
          keptTokens,
        }),
      )
    }
    delete state.waits![w.id]
  }
}

/** a helper's run ended. `sums` are the counts of that run, `model` the one that its last request went to, `listAt`
 * that request's time when the list still gave one. the list never takes in a helper's last request, so only these
 * counts can */
export function helperEnded(
  state: CoreState,
  input: { helperId: string; sums?: Sums; model?: string; at: number; listAt?: number; config: Config },
): Logged {
  const { helperId, model, at, listAt } = input
  const s = copyOf(state)
  const helper = own(s.helpers, helperId)
  // from here the list's sums hold this run, and a later one's counts would not
  if (helper !== undefined) delete helper.first
  for (const w of waitsOf(s)) {
    if (w.helper !== helperId || w.done) continue
    // a wait whose request an earlier run made: this run is all that came after it, so its counts are the growth
    const isAfterRun = isRunOver(s, helperId, w.gen)
    // another model has a cache of its own
    const sums = model === w.model ? input.sums : undefined
    if (isAfterRun && sums !== undefined && !hasReturn(w)) {
      w.base = { read: 0, write: 0, input: 0, tokens: 0 }
      delete w.after
    }
    // the sums with this run in them, as the list would have them: the run's counts, after such a wait and in a
    // first run. a run counts its requests to every model, so not when the list's sums can lack some of them
    const total = isAfterRun || (w.first && w.base?.hasOthers !== true) ? sums : undefined
    if (!w.over) {
      w.over = true
      if (listAt !== undefined && listAt !== w.gen) {
        w.nextAt = listAt
      } else {
        w.isLast = true
        // with no time from the list: it showed the old request when last read, so a next one was sent no
        // earlier than that, less the time a request takes to show
        if (total !== undefined && w.base !== undefined) w.nextAt = Math.max(w.gen, w.seenAt - SHOWN_LATE_MS)
      }
    }
    if (total !== undefined && !hasReturn(w)) w.after = total
    w.done = true
    delete w.first
    strip(w)
  }
  // the run's last request, not the time: a later run's requests are other ones, whatever the clock does. 0 for one
  // that neither the list nor a tick showed: a run ended, and no wait is taken for one after it
  const ended = (s.ended ??= Object.create(null) as Record<string, number>)
  ended[helperId] = listAt ?? helper?.gen ?? 0
  const logs: LogRecord[] = []
  closeWaits(s, at, logs)
  return { state: s, logs }
}

/** the session ends for good: what becomes of the waits that are still on will not be seen, nor what a ping in flight
 * costs. what the pings that ran cost is known */
export function endWaits(state: CoreState, at: number): Logged {
  const s = forgetSums(state)
  for (const w of waitsOf(s)) w.over = w.done = true
  const logs: LogRecord[] = []
  closeWaits(s, at, logs, new Set())
  return { state: s, logs }
}

/** no helper that started before the next tick is taken to be in its first run */
function forgetFirst(state: CoreState): CoreState {
  const s = copyOf(state)
  s.since = null
  for (const h of Object.values(s.helpers)) delete h.first
  for (const w of waitsOf(s)) delete w.first
  return s
}

/** the plugin can have missed the end of a run: a run that ends later need not be the next one after a wait */
export function forgetEnds(state: CoreState): CoreState {
  const s = forgetFirst(state)
  // a state that never ticked is seconds old, or from a version that kept no `since`: its first tick sets it
  if (state.since === undefined) delete s.since
  // that a run of each of these ended stays known
  for (const id of Object.keys(s.ended ?? {})) s.ended![id] = 0
  return s
}

/** the session changed within the process: the list's sums start over, so those read before say nothing */
export function forgetSums(state: CoreState): CoreState {
  const s = forgetFirst(state)
  for (const w of waitsOf(s)) delete w.base
  return s
}

// ---------------------------------------------------------------------------
// the state

/** a list of entries as a ping's result and the status line read it: a list that is not an array counts as empty,
 * and a malformed entry or observation (the checks of mergeUnshared, without its expiry, cut or order) is left out.
 * a list resumed with the state reaches both before the first tick merges it. a well-formed list comes back as it is */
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
    v: 2,
    session,
    unsharedMarked: [],
    helpers: Object.create(null),
    pings: Object.create(null),
    calibration: calibration !== undefined ? copyOf(calibration) : { pingAfterMs: config.pingAfterStartMs, delays: [], lateness: [] },
    backoffUntil: 0,
    backoffMs: 0,
  }
}

/** a helper's state at the start of a generation; the project the core first saw the helper in, and whether it is in
 * its first run, carry over. `project` is the core's project, and `first` the answer, for a helper with no state */
function startGeneration(
  row: AgentView,
  request: NonNullable<AgentView['lastRequest']>,
  before: HelperState | undefined,
  project: string | undefined,
  first?: true,
): HelperState {
  return strip<HelperState>({
    id: row.id,
    type: row.type,
    project: before !== undefined ? before.project : project,
    first: before !== undefined ? before.first : first,
    gen: request.at,
    base: request.at,
    model: request.model,
    ttl: request.cacheTtl,
    spent: 0,
    pings: 0,
    warm: false,
    logged: [],
  })
}

// ---------------------------------------------------------------------------
// the tick (docs/design.md, "Order within a tick")

export function tick(state: CoreState, input: TickInput): TickOutput {
  const { now, agents, config } = input
  const s = copyOf(state)
  if (input.project !== undefined) s.project = input.project
  // the plugin hears the end of each run after this, so it hears of each run of a helper that started later
  const since = s.since === undefined ? now - config.tickMs : s.since ?? now
  s.since = since
  const closedLogs: LogRecord[] = []
  const calibrateLogs: LogRecord[] = []
  const deadlineLogs: LogRecord[] = []
  const helperLogs: LogRecord[] = []
  const launches: Launch[] = []

  // 0. the pings that a copy of the plugin finds in flight at its first tick: their results go to the
  // copy that made the calls, so this one closes them
  if (input.firstTick) {
    for (const ping of pingsByHelper(s)) {
      closedLogs.push(failedLine(s, ping, now, 'reload'))
      delete s.pings[ping.id]
    }
  }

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

  const rows = rowsById(agents)

  // 2. the deadlines of the pings in flight
  let deadlineFailed = false
  for (const ping of pingsByHelper(s)) {
    if (now < deadlineOf(ping, config)) continue
    deadlineLogs.push(failedLine(s, ping, now, 'deadline'))
    deadlineFailed = true
    delete s.pings[ping.id]
  }
  if (deadlineFailed) startOrDoubleBackoff(s, now, config)

  // 3. each helper's generation, eligibility and marks, in ascending order of id
  for (const id of Object.keys(s.helpers)) {
    const row = rows.get(id)
    if (row === undefined || isEnded(row.status)) delete s.helpers[id]
  }
  const firstSeen: Record<string, string | null> = Object.create(null)
  if (s.firstSeen !== null && typeof s.firstSeen === 'object' && !Array.isArray(s.firstSeen)) {
    for (const [id, project] of Object.entries(s.firstSeen)) {
      const row = rows.get(id)
      if ((typeof project === 'string' || project === null) && row !== undefined && !isEnded(row.status) && own(s.helpers, id) === undefined) firstSeen[id] = project
    }
  }
  s.firstSeen = firstSeen
  const busy = new Set(Object.values(s.pings).map(p => p.helperId))
  const due: { h: HelperState; row: AgentView; latest: number }[] = []
  const ids = [...rows.keys()].sort(byString)
  for (const id of ids) {
    const row = rows.get(id)!
    if (isEnded(row.status)) continue
    const request = requestOf(row)
    let h = own(s.helpers, id)
    if (h === undefined && own(firstSeen, id) === undefined) firstSeen[id] = input.firstTick ? null : s.project ?? null
    if (request !== undefined) {
      if (h === undefined) {
        const first = row.startTime !== undefined && row.startTime >= since && own(s.ended ?? {}, id) === undefined ? true : undefined
        h = s.helpers[id] = startGeneration(row, request, undefined, firstSeen[id] ?? undefined, first)
        delete firstSeen[id]
      } else if (request.at !== h.gen) {
        h = s.helpers[id] = startGeneration(row, request, h, s.project)
      }
    }
    if (h === undefined) continue
    h.type = row.type
    // the session's switch is off: the books are kept, and no helper is judged, so no line is logged for one
    if (s.pingsOff === true) continue

    // rules 1 and 2 are silent; rule 3 logs a stop line
    if (!isActive(row.status) || request?.cacheTtl !== '5m') continue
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
    if (h.pings > 0 && h.prefix !== undefined && h.spent >= (1.25 - readPrice(h.model)) * h.prefix) {
      h.mark = 'exhausted'
      onceLine(s, h, now, 'stop', 'exhausted', row.pendingTool, helperLogs)
      continue
    }
    due.push({ h, row, latest })
  }

  // the books of the waits: before the launches, which begin new ones from this reading
  readWaits(s, now, rows)

  // 4. the due pings launch: the back-off first, then a slot. the helpers refused in this generation
  // come last, so that they keep no slot from another one; then nearest latest first, then by id
  const refused = (h: HelperState): number => (h.logged.includes('refused') ? 1 : 0)
  due.sort((a, b) => refused(a.h) - refused(b.h) || a.latest - b.latest || byString(a.h.id, b.h.id))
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
    // a clock that went back can give a time again. the result of a ping whose id an observation
    // holds would not count, so the launch takes the first time whose id is free
    const seen = wellFormed(s.calibration.unshared).flatMap(entry => entry.seen)
    let launchAt = now
    while (seen.some(o => o.id === `${h.id}@${launchAt}`)) launchAt++
    const id = `${h.id}@${launchAt}`
    s.pings[id] = strip<PingState>({
      id,
      helperId: h.id,
      project: s.project,
      helperProject: h.project,
      type: h.type,
      gen: h.gen,
      base: h.base,
      model: h.model,
      ttl: h.ttl,
      launchAt,
      latenessMs,
      pendingTool: row.pendingTool !== undefined ? copyOf(row.pendingTool) : undefined,
    })
    openWait(s, h, row, now)
    h.pings++
    taken++
    launches.push({ id, helperId: h.id })
  }

  const returnLogs: LogRecord[] = []
  closeWaits(s, now, returnLogs)

  // the lines of the helpers come in ascending order of id (the sort is stable)
  helperLogs.sort((a, b) => byString(a.helper ?? '', b.helper ?? ''))
  return { state: s, launches, logs: [...closedLogs, ...calibrateLogs, ...deadlineLogs, ...helperLogs, ...returnLogs] }
}

// ---------------------------------------------------------------------------
// a ping's life (docs/design.md, "A ping's life" and "A ping's outcome")

const COUNTS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const

/** the four counts of a well-formed usage, and nothing else of it; undefined for any other value */
function countsOf(usage: unknown): Usage | undefined {
  if (usage === null || typeof usage !== 'object') return undefined
  const given = usage as Record<string, unknown>
  if (!COUNTS.every(k => Number.isFinite(given[k]) && (given[k] as number) >= 0)) return undefined
  return Object.fromEntries(COUNTS.map(k => [k, given[k]])) as Usage
}

/** keeps the counts and the model of a ping that ran, so that the reply's text goes no further */
export function readResult(result: unknown): PingResult {
  if (result === null || typeof result !== 'object') return { ran: false, reason: 'other' }
  const { isAnswered, reason, usage, model } = result as Record<string, unknown>
  if (isAnswered === true || reason === 'empty-reply') {
    const counts = countsOf(usage)
    // with no counts no outcome can be given
    if (counts === undefined) return { ran: false, reason: 'other' }
    return typeof model === 'string' && model !== '' ? { ran: true, usage: counts, model } : { ran: true, usage: counts }
  }
  if (reason === 'api-error') return { ran: false, reason: 'api-error' }
  if (reason === 'aborted') return { ran: false, reason: 'timeout' }
  return { ran: false, reason: 'other' }
}

/** the ping of a result or a refusal that counts: it is in flight, and `at` is before its deadline */
function pingOf(state: CoreState, id: string, at: number, config: Config): PingState | undefined {
  const ping = own(state.pings, id)
  return ping !== undefined && at < deadlineOf(ping, config) ? ping : undefined
}

export function pingSettled(
  state: CoreState,
  input: { id: string; result: PingResult; requestAt: number; at: number; config: Config },
): Logged {
  const { id, result, requestAt, at, config } = input
  const s = copyOf(state)
  const ping = pingOf(s, id, at, config)
  if (ping === undefined) return { state: s, logs: [] }
  delete s.pings[id]
  const delayMs = Math.max(0, requestAt - ping.launchAt)
  if (!result.ran) {
    startOrDoubleBackoff(s, at, config)
    return { state: s, logs: [failedLine(s, ping, at, result.reason, { requestAt, delayMs })] }
  }

  const { usage } = result
  const outcome = classify(usage)
  const cost = weightedCost(usage, result.model ?? ping.model)
  const prefix = prefixOf(usage)
  const pingAfterMs = s.calibration.pingAfterMs

  // calibration learns from every ping that ran: the delay rule first, then a confirmed miss
  const calibrateLogs: LogRecord[] = []
  s.calibration.delays = withSample(s.calibration.delays, delayMs, config.samples)
  applyDelayRule(s, at, config, calibrateLogs)
  const miss = outcome === 'rewritten' && requestAt > ping.base + config.ttlMs - config.lateToleranceMs
  if (miss) applyMiss(s, at, config, calibrateLogs)

  const { helper, current } = standing(s, ping)
  // only a ping of a helper first seen in the ping's own project says something about that project
  if (ping.project !== undefined && ping.helperProject === ping.project && ping.type !== undefined && (outcome === 'reused' || (current && outcome === 'rewritten' && !miss && readUnderTenth(usage)))) {
    const entries = wellFormed(s.calibration.unshared)
    const before = entries.find(one => one.project === ping.project && one.type === ping.type)
    if (!before?.seen.some(o => o.id === id)) {
      const seen = [...(before?.seen ?? []), { id, at, zero: outcome !== 'reused' }]
        .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(-config.maxUnsharedPings)
      const entry = { project: ping.project, type: ping.type, seen }
      s.calibration.unshared = [...entries.filter(one => one.project !== ping.project || one.type !== ping.type), entry].sort((a, b) => byString(a.project, b.project) || byString(a.type, b.type))
    }
  }

  // the wait that the ping was made for, also when the helper has moved on
  const wait = s.waits === undefined ? undefined : own(s.waits, waitId(ping.helperId, ping.gen))
  if (wait !== undefined) {
    wait.ran++
    wait.spent += cost
    wait.prefix = prefix
    wait.pingRead = usage.cache_read_input_tokens
    if (outcome === 'partly' && usage.cache_creation_input_tokens === 0) wait.isPart = true
    else delete wait.isPart
  }

  const stopLogs: LogRecord[] = []
  if (helper !== undefined && current) {
    helper.spent += cost
    helper.prefix = prefix
    if (outcome === 'reused') {
      helper.base = requestAt
      helper.warm = true
      s.backoffMs = 0
      s.backoffUntil = 0
    } else if (miss) {
      // the ping wrote the prefix again
      helper.base = requestAt
    } else if (outcome === 'partly' && usage.cache_creation_input_tokens === 0 && fortieths(helper.spent) < fortieths((1.25 - readPrice(helper.model)) * usage.cache_read_input_tokens)) {
      // it renewed the part that it read, and the pings have cost less than that part is worth: go on.
      // the rest expires, so the helper is not warm
      helper.base = requestAt
      helper.warm = false
    } else if (outcome !== 'uncached' && (largeWrite(usage) || usage.cache_creation_input_tokens === 0) && helper.mark === undefined) {
      // a large write with no known cause; or no write, and the part that was read is not worth another ping
      helper.mark = 'suspended'
      onceLine(s, helper, at, 'stop', 'suspended', ping.pendingTool, stopLogs)
    }
  }

  const line = pingLine(s, ping, at, pingAfterMs, {
    requestAt,
    delayMs,
    read: usage.cache_read_input_tokens,
    write: usage.cache_creation_input_tokens,
    input: usage.input_tokens,
    output: usage.output_tokens,
    cost,
    prefix,
    outcome,
  })
  return { state: s, logs: [line, ...calibrateLogs, ...stopLogs] }
}

export function pingRefused(state: CoreState, input: { id: string; at: number; config: Config }): Logged {
  const { id, at, config } = input
  const s = copyOf(state)
  const ping = pingOf(s, id, at, config)
  if (ping === undefined) return { state: s, logs: [] }
  delete s.pings[id]
  const logs: LogRecord[] = []
  const { helper, current } = standing(s, ping)
  if (helper !== undefined && current) {
    // a helper that left the list and came back has a new state, which never counted this ping
    helper.pings = Math.max(0, helper.pings - 1)
    onceLine(s, helper, at, 'skip', 'refused', ping.pendingTool, logs)
  }
  return { state: s, logs }
}

/** takes out a ping whose call was not made: nothing was sent, so only its slot and its count are given back */
export function discardUnsent(state: CoreState, id: string): CoreState {
  const s = copyOf(state)
  const ping = own(s.pings, id)
  if (ping === undefined) return s
  delete s.pings[id]
  const { helper, current } = standing(s, ping)
  if (helper !== undefined && current) helper.pings = Math.max(0, helper.pings - 1)
  return s
}

// ---------------------------------------------------------------------------
// the status line (docs/design.md, "The status line" and "Edge cases")

export function warmCount(state: CoreState, input: { now: number; agents: readonly AgentView[]; config: Config }): number {
  const { now, agents, config } = input
  if (state.pingsOff === true) return 0
  const entries = wellFormed(state.calibration.unshared)
  let n = 0
  for (const row of rowsById(agents).values()) {
    const request = requestOf(row)
    if (!isActive(row.status) || request === undefined) continue
    const h = own(state.helpers, row.id)
    if (row.type !== undefined && entries.some(entry => state.project !== undefined && entry.project === state.project && entry.type === row.type && unshared(entry, config))) continue
    if (h === undefined || !h.warm || !(now < h.base + config.ttlMs)) continue
    // a row that shows a generation no tick has seen yet does not count
    if (request.at === h.gen) n++
  }
  return n
}

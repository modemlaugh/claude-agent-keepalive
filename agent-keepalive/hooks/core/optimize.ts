// the core of `/agent-keepalive optimize`: pure functions over plain data. no
// `$`, no clock, no I/O. docs/design.md, "The optimize command", is the
// specification, and "The interface" there lists the exports.

import { DEFAULT_CONFIG, readPrice } from './index'
import type { Ttl } from './index'

/** one answer of `$.fs.read` holds no more */
export const RANGE_BYTES = 4_194_304
/** one call of `$.fs.write` takes no more, in bytes of UTF-8 */
export const PART_BYTES = 4_194_304
/** costs are whole numbers of fortieths of a weighted token: each price is then a whole number, and so each limit is exact */
export const COST_UNITS = 40

// ---------------------------------------------------------------------------
// the tool, the command and the OK

export const TOOL: { name: string; description: string; inputSchema: Record<string, unknown>; isDeferred: boolean } = {
  name: 'optimize',
  description:
    "The numbers for /agent-keepalive optimize, from this computer's session logs. Use it only as that skill says. " +
    '`look` counts the session logs of the last `days` days: names, sizes and dates only, it opens none. `analyze` reads ' +
    "the logs of the last `look`, writes one line of numbers for each run to a file in the plugin's data folder, and " +
    'returns the report. It is refused until the user has answered after that `look`: tell the user what will be read ' +
    'and what of it reaches you, ask for an OK and end your turn. `settings` says which prompt cache lifetime is in ' +
    "force in this session's folder, and what decides it.",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['look', 'analyze', 'settings'], description: 'What to do.' },
      days: { type: 'integer', description: 'For look: a whole number from 1 to 365. 30 when left out.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  isDeferred: true,
}

export const TEXTS = {
  SUBAGENT: 'This tool works in the main conversation only, not in a subagent.',
  BAD_ACTION: 'The action must be `look`, `analyze` or `settings`.',
  BAD_DAYS:
    'Refused: `days` must be a whole number from 1 to 365, given as a number and not as a text. Nothing was looked at. ' +
    "If the user's own number is not in the range, tell the user the range.",
  NO_COMMAND:
    'Refused, and no log was opened: the user has not typed /agent-keepalive optimize in this session, or the session ' +
    'was cleared since. Ask the user to type it.',
  NO_LOOK: 'Refused, and no log was opened: first call `look`, tell the user what will be read, ask for an OK and end your turn.',
  NO_ANSWER:
    'Refused, and no log was opened: the user has not answered since the last `look`. Tell the user what will be read, ' +
    'ask for an OK in your reply and end your turn. Call `analyze` only after a yes.',
  NO_FOLDER: 'The session logs cannot be found: none of CLAUDE_CONFIG_DIR, HOME and USERPROFILE is set.',
  STOPPED: 'Stopped before the end. There is no result.',
  FAILED: 'The plugin could not finish this. There is no result. A smaller number of days can help.',
}

export const COMMANDS: readonly string[] = ['agent-keepalive', 'agent-keepalive:agent-keepalive']

/** the command with the first word `optimize` */
export function isOptimize(command: string, args: string): boolean {
  return COMMANDS.includes(command) && args.trim().split(/\s+/)[0] === 'optimize'
}

const PERSONS: readonly unknown[] = ['composer', 'bridge', 'slack-ping', 'sdk']

/** a prompt that a person sent, and that is not a command's own */
export function isPersonsPrompt(e: { origin?: { kind?: unknown }; command?: unknown }): boolean {
  return PERSONS.includes(e.origin?.kind) && e.command === undefined
}

/** the days of a `look`: null for a value that is refused */
export function daysOf(value: unknown): number | null {
  if (value === undefined) return 30
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 365 ? value : null
}

// ---------------------------------------------------------------------------
// the folders that the environment names

export type PlaceEnv = {
  CLAUDE_CONFIG_DIR: string | undefined
  HOME: string | undefined
  USERPROFILE: string | undefined
  TMPDIR: string | undefined
  TEMP: string | undefined
  TMP: string | undefined
}
export type Places = { config?: string; home?: string; temp: string[] }

const TEMP_ROOTS: readonly string[] = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']

/** a path without the slashes at its end */
const trimmed = (path: string): string => path.replace(/[\\/]+$/, '')

/** whether a path starts with a drive letter: Windows does not tell its letters' case apart */
const isOnDrive = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path)

/** a path as two folders are compared: `\` read as `/`, no slash at the end, and one case for a path on a drive */
function compared(path: string): string {
  const plain = trimmed(path).replaceAll('\\', '/')
  return isOnDrive(path) ? plain.toLowerCase() : plain
}

export function placesOf(env: PlaceEnv): Places {
  // a variable that is empty counts as not set
  const home = env.HOME || env.USERPROFILE || undefined
  const config = env.CLAUDE_CONFIG_DIR ? trimmed(env.CLAUDE_CONFIG_DIR) : home && `${trimmed(home)}/.claude`
  // a temporary root is an absolute path below the root of a disk
  const named = [env.TMPDIR, env.TEMP, env.TMP]
    .map((value) => compared(value ?? ''))
    .filter((path) => /^(\/|[A-Za-z]:\/)/.test(path))
  return {
    ...(config === undefined ? {} : { config }),
    ...(home && trimmed(home) ? { home: trimmed(home) } : {}),
    temp: [...TEMP_ROOTS, ...named],
  }
}

// ---------------------------------------------------------------------------
// how a folder is written

const TEMPORARY = 'temporary folders'

/** whether a path, as it is compared, is a folder or below it */
const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`)

const isTemporary = (path: string, places: Places): boolean => places.temp.some((root) => isWithin(compared(path), root))

/** a name from a log with no control character and no double quote */
const plain = (name: string): string => name.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '?').replaceAll('"', "'")

/** a path cleaned, with the home folder written as `~` */
function cleaned(path: string, { home }: Places): string {
  return plain(home !== undefined && isWithin(compared(path), compared(home)) ? `~${path.slice(home.length)}` : path)
}

/** a name of more than 200 characters (code points) keeps its first 99 and its last 100 */
function cut(name: string): string {
  // a code point has at most two code units, so these hold more than 200 if the name does
  const head = [...name.slice(0, 402)]
  if (head.length <= 200) return name
  return `${head.slice(0, 99).join('')}…${[...name.slice(-200)].slice(-100).join('')}`
}

/** a folder's path as it is shown, without the quotes */
const pathShown = (path: string, places: Places): string => cut(cleaned(path, places))

/** an agent type or a model as it is shown, without the quotes: not a path, so the home folder stays */
const nameShown = (name: string): string => cut(plain(name))

export function folderName(path: string, places: Places): string {
  return isTemporary(path, places) ? TEMPORARY : `"${pathShown(path, places)}"`
}

// ---------------------------------------------------------------------------
// the reader of one log

export type LogRequest = {
  id: string
  start: number
  end: number
  model?: string
  entrypoint?: string
  cwd?: string
  agentType?: string
  isSidechain: boolean
  read: number
  write: number
  writeHour: number
  input: number
}
export type Log = { path: string; requests: LogRequest[]; broken: number }
export type LogReader = { push(bytes: Uint8Array): void; end(): Log }

const NEWLINE = 0x0a

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined

/** a text field: an empty one, or one that is no text, counts as missing */
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

/** a token count: one that is missing, or not a whole number from 0 to 2^53 - 1, is 0. so the costs stay whole numbers */
const count = (value: unknown): number => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0)

/** what one line holds: a row of a request, 'broken' for a broken row, or null for a line that is not counted */
function rowOf(bytes: () => Uint8Array, decoder: TextDecoder, since: number): LogRequest | 'broken' | null {
  let value: unknown
  let line: string | undefined
  try {
    line = decoder.decode(bytes())
    value = JSON.parse(line)
  } catch {
    // looked at only here, so that a good line is read once
    return line?.trim() === '' ? null : 'broken'
  }
  const row = object(value)
  const message = object(row?.message)
  const usage = object(message?.usage)
  if (row?.type !== 'assistant' || !message || !usage || Array.isArray(usage)) return null
  if (message.model === '<synthetic>') return null
  const id = text(message.id)
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
  if (id === undefined || Number.isNaN(at)) return 'broken'
  if (at < since) return null
  const split = object(usage.cache_creation)
  const writeHour = count(split?.ephemeral_1h_input_tokens)
  const request: LogRequest = {
    id,
    start: at,
    end: at,
    model: text(message.model),
    entrypoint: text(row.entrypoint),
    cwd: text(row.cwd),
    isSidechain: row.isSidechain === true,
    read: count(usage.cache_read_input_tokens),
    // the larger of the total and the split, so that no written token is lost
    write: Math.max(count(usage.cache_creation_input_tokens), count(split?.ephemeral_5m_input_tokens) + writeHour),
    writeHour,
    input: count(usage.input_tokens),
  }
  // no key at all without one. set here and not spread into the object above, which slows the reader
  const agentType = text(row.attributionAgent)
  if (agentType !== undefined) request.agentType = agentType
  return request
}

/** a further row of a request: the earliest and the latest time, the largest counts, the first model */
function addRow(request: LogRequest, row: LogRequest): void {
  request.start = Math.min(request.start, row.start)
  request.end = Math.max(request.end, row.end)
  request.model ??= row.model
  request.isSidechain ||= row.isSidechain
  request.read = Math.max(request.read, row.read)
  request.write = Math.max(request.write, row.write)
  request.writeHour = Math.max(request.writeHour, row.writeHour)
  request.input = Math.max(request.input, row.input)
}

function joined(pieces: readonly Uint8Array[], length: number): Uint8Array {
  const whole = new Uint8Array(length)
  let at = 0
  for (const piece of pieces) {
    whole.set(piece, at)
    at += piece.length
  }
  return whole
}

export function logReader(path: string, since: number): LogReader {
  const decoder = new TextDecoder()
  const requests = new Map<string, LogRequest>()
  let broken = 0
  // the line whose newline has not come: its pieces, and their length
  let pieces: Uint8Array[] = []
  let length = 0

  /** takes the line that ends with `last` */
  function endLine(last: Uint8Array): void {
    const whole = length + last.length
    if (whole > 0) {
      const row = rowOf(() => (pieces.length === 0 ? last : joined([...pieces, last], whole)), decoder, since)
      if (row === 'broken') broken += 1
      else if (row !== null) {
        const request = requests.get(row.id)
        if (request) addRow(request, row)
        else requests.set(row.id, row)
      }
    }
    pieces = []
    length = 0
  }

  return {
    push(bytes) {
      let from = 0
      for (let at = bytes.indexOf(NEWLINE); at >= 0; at = bytes.indexOf(NEWLINE, from)) {
        endLine(bytes.subarray(from, at))
        from = at + 1
      }
      length += bytes.length - from
      // the rest is copied, so that the caller's buffer is its own again
      if (from < bytes.length) pieces.push(bytes.slice(from))
    },
    end() {
      endLine(new Uint8Array(0))
      return { path, requests: [...requests.values()], broken }
    },
  }
}

// ---------------------------------------------------------------------------
// the runs

export type Wait = { ms: number; cached: number; before: Ttl; isLost: boolean; lost: number }
export type RunRequest = { id: string; start: number; ttl: Ttl; model?: string; read: number; write: number; wait?: Wait }
export type Run = {
  path: string
  kind: 'main' | 'headless' | 'helper'
  ttl: Ttl
  start: number
  end: number
  folder?: string
  agentType?: string
  requests: RunRequest[]
}

/** fewer tokens than this in the cache, or as many, and a gap is no wait */
const SMALL_CACHE = 1000

/** paths, of logs and of folders, are ordered by code units */
const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** for each id the path of the log that owns it: of those that hold it, the one whose own first request is the oldest,
 * then the one with the smallest path. so the order in which the logs were read changes nothing */
function ownersOf(logs: readonly Log[]): Map<string, string> {
  const oldestFirst = logs
    .map((log) => ({ log, first: log.requests.reduce((first, request) => Math.min(first, request.start), Infinity) }))
    .sort((a, b) => a.first - b.first || byCodeUnits(a.log.path, b.log.path))
  const owners = new Map<string, string>()
  for (const { log } of oldestFirst)
    for (const { id } of log.requests) if (!owners.has(id)) owners.set(id, log.path)
  return owners
}

const isUnderSubagents = (path: string): boolean => path.split('/').slice(0, -1).includes('subagents')

/** the kind of the requests of a log that are no helper's */
function kindOf(requests: readonly LogRequest[]): 'main' | 'headless' {
  const entrypoint = requests[0]?.entrypoint
  return entrypoint?.startsWith('sdk') ? 'headless' : 'main'
}

/** the lifetime of each request of a run, and the run's: undefined for a run that never wrote */
function lifetimesOf(requests: readonly LogRequest[]): { each: Ttl[]; last: Ttl } | undefined {
  const ttlOf = (request: LogRequest): Ttl => (request.writeHour > 0 ? '1h' : '5m')
  const first = requests.find((request) => request.write > 0)
  if (first === undefined) return undefined
  // one that wrote nothing has the lifetime before it, and at the start that of the first that wrote
  let current = ttlOf(first)
  const each = requests.map((request) => (request.write > 0 ? (current = ttlOf(request)) : current))
  return { each, last: current }
}

/** the wait between two requests of a run, if it is one. `before` is the lifetime of the first */
function waitBetween(first: LogRequest, second: LogRequest, before: Ttl): Wait | undefined {
  const ms = second.start - first.end
  const cached = first.read + first.write
  if (ms < DEFAULT_CONFIG.ttlMs) return undefined
  if (first.model === undefined || second.model !== first.model) return undefined
  if (cached <= SMALL_CACHE) return undefined
  // less than half of it sent: the conversation was compacted or cleared
  if (2 * (second.read + second.write + second.input) < cached) return undefined
  const isLost = 2 * second.read < cached
  return { ms, cached, before, isLost, lost: isLost ? Math.min(cached - second.read, second.write) : 0 }
}

/** the run of these requests of one log, in the order of their starts. a copied request counts for nothing, but it
 * still gives the run its folder, agent type and lifetime, and stands before the next one. the run's time is that of
 * the requests that count, so that a resumed session starts where its own work starts */
function runOf(
  path: string,
  kind: Run['kind'],
  requests: readonly LogRequest[],
  owners: ReadonlyMap<string, string>,
): Run | 'never-wrote' | undefined {
  const isOwned = (request: LogRequest) => owners.get(request.id) === path
  const owned = requests.filter(isOwned)
  if (owned.length === 0) return undefined
  const ttls = lifetimesOf(requests)
  if (ttls === undefined) return 'never-wrote'
  const folder = requests[0]?.cwd
  const agentType = kind === 'helper' ? requests[0]?.agentType : undefined
  return {
    path,
    kind,
    ttl: ttls.last,
    start: owned[0]!.start,
    end: owned.reduce((end, request) => Math.max(end, request.end), 0),
    ...(folder === undefined ? {} : { folder }),
    ...(agentType === undefined ? {} : { agentType }),
    requests: requests.flatMap((request, i) => {
      if (!isOwned(request)) return []
      const { id, start, model, read, write } = request
      const wait = i === 0 ? undefined : waitBetween(requests[i - 1]!, request, ttls.each[i - 1]!)
      return [{ id, start, ttl: ttls.each[i]!, model, read, write, ...(wait ? { wait } : {}) }]
    }),
  }
}

export function runsOf(logs: readonly Log[]): { runs: Run[]; neverWrote: number } {
  const owners = ownersOf(logs)
  const runs: Run[] = []
  let neverWrote = 0
  for (const log of [...logs].sort((a, b) => byCodeUnits(a.path, b.path))) {
    // a stable sort: requests with one start stay in the log's order
    const ordered = [...log.requests].sort((a, b) => a.start - b.start)
    const isHelper = isUnderSubagents(log.path)
    const helpers = ordered.filter((request) => isHelper || request.isSidechain)
    const others = ordered.filter((request) => !(isHelper || request.isSidechain))
    for (const run of [runOf(log.path, kindOf(others), others, owners), runOf(log.path, 'helper', helpers, owners)]) {
      if (run === 'never-wrote') neverWrote += 1
      else if (run) runs.push(run)
    }
  }
  return { runs, neverWrote }
}

// ---------------------------------------------------------------------------
// the cost of each choice

export type Choice = '5m' | '1h' | 'pings'

/** a five-minute write and a one-hour one, in fortieths of a weighted token */
const WRITE_5M = 1.25 * COST_UNITS
const WRITE_1H = 2 * COST_UNITS
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
/** the most pings that a wait gets, by the read price in fortieths: ceil((1.25 - p) / p), without a division */
const GIVE_UP: Readonly<Record<number, number>> = { 1: 49, 2: 24, 4: 12 }

/** a choice, or what a helper on five minutes had as it was: this plugin's pings, which are in no log */
type How = Choice | 'kept'

/** how a run was, at its own lifetime */
const asItWas = ({ kind, ttl }: Run): How => (ttl === '1h' ? '1h' : kind === 'helper' ? 'kept' : '5m')

/** what the wait before a request moves between reading and writing: `more` is the tokens that are written again in
 * place of a read, below 0 when a write is spared, and `pings` is the tokens that pings read */
type Moved = { more: number; pings: number }

function movedBy(run: Run, { wait, read }: RunRequest, how: How, price: number): Moved {
  if (wait === undefined) return { more: 0, pings: 0 }
  const { ms, cached, before, isLost, lost } = wait
  // what the second request read of what was in the cache
  const reread = Math.min(read, cached)
  // without pings a helper's kept cache is written again, since on five minutes it was a ping that kept it
  if (how === '5m') return { more: !isLost && (run.kind === 'helper' || before === '1h') ? reread : 0, pings: 0 }
  if (how === '1h') {
    if (before === '1h') return { more: 0, pings: 0 }
    if (isLost) return { more: ms < HOUR_MS ? -lost : 0, pings: 0 }
    // kept for an hour or longer: pings kept it, and one hour would not have
    return { more: ms >= HOUR_MS ? reread : 0, pings: 0 }
  }
  const due = Math.floor(ms / DEFAULT_CONFIG.pingAfterStartMs)
  const most = GIVE_UP[price * COST_UNITS]!
  // a lost wait may have had no pings, and a wait that began on one hour needed none
  if (how === 'kept') return { more: 0, pings: !isLost && before === '5m' ? Math.min(due, most) * cached : 0 }
  if (due > most) return { more: isLost ? 0 : reread, pings: most * cached }
  return { more: isLost && (before !== '1h' || ms >= HOUR_MS) ? -lost : 0, pings: due * cached }
}

const sum = <T>(items: readonly T[], of: (item: T) => number): number => items.reduce((total, item) => total + of(item), 0)

/** one request's writes and reads, with what a choice moved between them: in fortieths of a weighted token */
const costWith = (how: How, { read, write }: RunRequest, { more, pings }: Moved, price: number): number =>
  (how === '1h' ? WRITE_1H : WRITE_5M) * (write + more) + price * COST_UNITS * (read - more + pings)

/** the cost of a run's cache, its writes and its reads, under one choice: in fortieths of a weighted token */
export const costOf = (run: Run, choice: Choice): number => statsOf(run).at[choice]

/** the cost as it was: at the run's own lifetime, and for a helper on five minutes with the pings that kept a wait */
export const costNow = (run: Run): number => statsOf(run).now

// ---------------------------------------------------------------------------
// the rows

export type Kind = 'main' | 'headless-5m' | 'headless-1h' | 'helpers'
export type Row = {
  kind: Kind
  name?: string
  readPrice?: number
  isAssumed?: boolean
  runs: { '5m': number; '1h': number }
  days: number
  requests: number
  waits: number
  lostWaits: number
  lostTokens: number
  now: number
  at: { '5m': number; '1h': number; pings?: number }
}
export type List = { rows: Row[]; rest: { rows: number; cost: number; assumed?: string[] } }
export type Analysis = { runs: number; kinds: Row[]; models: List; types: List; folders: List }

/** a list shows no more rows than this */
export const LIST_ROWS = 20

/** the kinds, in the order of the tables */
const KIND_ORDER: readonly Kind[] = ['main', 'headless-5m', 'headless-1h', 'helpers']

/** headless runs are two kinds, since runs that are billed in different ways have different defaults */
const kindOfRow = ({ kind, ttl }: Run): Kind => (kind === 'main' ? 'main' : kind === 'helper' ? 'helpers' : `headless-${ttl}`)

/** what tells a row of a list from another: a name as the log gives it, null for the temporary folders, and undefined
 * for what the log does not name */
type Key = string | null | undefined

/** a run in a row, with the numbers of those of its requests that are the row's */
type Part = { run: Run; stats: Stats }
type Keyed = Part & { key: Key }

const keyText = (key: Key): string => (key === null ? TEMPORARY : (key ?? 'unknown'))

/** by name, with the temporary and the unknown after every name from a log */
const byName = (a: Key, b: Key): number =>
  Number(typeof a !== 'string') - Number(typeof b !== 'string') || byCodeUnits(keyText(a), keyText(b))

/** the day of a time, in UTC */
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** a model's read price, and whether the plugin assumed it: each price that it knows differs from the standard one */
function priceOf(model: string | undefined): { readPrice: number; isAssumed: boolean } {
  return { readPrice: readPrice(model), isAssumed: readPrice(model) === readPrice(undefined) }
}

/** the requests of a run by their model, the models in the order of their first requests */
function byModel({ requests }: Run): Map<string | undefined, RunRequest[]> {
  const models = new Map<string | undefined, RunRequest[]>()
  for (const request of requests) {
    const of = models.get(request.model)
    if (of) of.push(request)
    else models.set(request.model, [request])
  }
  return models
}

/** the numbers of some requests: a row and a line of the file are sums of these. the days are whole days since 1970 */
type Stats = Record<'requests' | 'waits' | 'lostWaits' | 'lostTokens' | 'now', number> & {
  days: Set<number>
  at: Record<Choice, number>
}

const emptyStats = (): Stats => ({
  days: new Set(),
  requests: 0,
  waits: 0,
  lostWaits: 0,
  lostTokens: 0,
  now: 0,
  at: { '5m': 0, '1h': 0, pings: 0 },
})

function addStats(to: Stats, from: Stats): void {
  for (const day of from.days) to.days.add(day)
  for (const field of ['requests', 'waits', 'lostWaits', 'lostTokens', 'now'] as const) to[field] += from[field]
  for (const choice of ['5m', '1h', 'pings'] as const) to.at[choice] += from.at[choice]
}

function rowFor(kind: Kind, parts: readonly Part[]): Row {
  const stats = emptyStats()
  for (const part of parts) addStats(stats, part.stats)
  const on = (ttl: Ttl) => parts.filter(({ run }) => run.ttl === ttl).length
  const { days, requests, waits, lostWaits, lostTokens, now, at } = stats
  return {
    kind,
    runs: { '5m': on('5m'), '1h': on('1h') },
    days: days.size,
    requests,
    waits,
    lostWaits,
    lostTokens,
    now,
    at: { '5m': at['5m'], '1h': at['1h'], ...(kind === 'helpers' ? { pings: at.pings } : {}) },
  }
}

/** one row for each kind and key: those that cost most, and what is left of the others. `naming` gives the fields
 * that name a row */
function listOf(parts: readonly Keyed[], naming: (key: Key) => Pick<Row, 'name' | 'readPrice' | 'isAssumed'>): List {
  const all = KIND_ORDER.flatMap((kind) => {
    const groups = new Map<Key, Keyed[]>()
    for (const part of parts) {
      if (kindOfRow(part.run) !== kind) continue
      const group = groups.get(part.key)
      if (group) group.push(part)
      else groups.set(part.key, [part])
    }
    return [...groups].map(([key, group]) => ({ key, row: { ...naming(key), ...rowFor(kind, group) } }))
  })
    .sort(
      (a, b) =>
        b.row.now - a.row.now || KIND_ORDER.indexOf(a.row.kind) - KIND_ORDER.indexOf(b.row.kind) || byName(a.key, b.key),
    )
    .map(({ row }) => row)
  const left = all.slice(LIST_ROWS)
  const assumed = [...new Set(left.filter((row) => row.isAssumed).map((row) => row.name!))]
  return {
    rows: all.slice(0, LIST_ROWS),
    rest: { rows: left.length, cost: sum(left, (row) => row.now), ...(assumed.length > 0 ? { assumed } : {}) },
  }
}

/** what tells each run's folder from the others. a folder on a drive can have several spellings: the smallest stands
 * for all of them, whatever the order of the runs */
function folderKeys(runs: readonly Run[], places: Places): (run: Run) => Key {
  const spellings = new Map<string, string>()
  for (const { folder } of runs) {
    if (folder === undefined || !isOnDrive(folder)) continue
    const smallest = spellings.get(compared(folder))
    if (smallest === undefined || byCodeUnits(folder, smallest) < 0) spellings.set(compared(folder), folder)
  }
  return ({ folder }) => {
    if (folder === undefined) return undefined
    if (isTemporary(folder, places)) return null
    return isOnDrive(folder) ? spellings.get(compared(folder)) : folder
  }
}

export function analysisOf(runs: readonly Run[], places: Places): Analysis {
  return measureRuns(runs, places).analysis()
}

function analysisFrom(runs: readonly Run[], places: Places, numbers: Map<Run, Measured>): Analysis {
  const whole = (run: Run, key: Key): Keyed => ({ run, stats: numbers.get(run)!.stats, key })
  const folderOf = folderKeys(runs, places)
  /** a name from the log in quotes, so that none can look like `unknown` */
  const named = (key: Key, shown: (name: string) => string) => (typeof key === 'string' ? `"${shown(key)}"` : keyText(key))
  return {
    runs: runs.length,
    kinds: KIND_ORDER.flatMap((kind) => {
      const members = runs.filter((run) => kindOfRow(run) === kind)
      return members.length > 0 ? [rowFor(kind, members.map((run) => whole(run, undefined)))] : []
    }),
    models: listOf(
      runs.flatMap((run) => numbers.get(run)!.models.map(({ key, stats }) => ({ run, stats, key }))),
      // a model is never null
      (key) => ({ name: named(key, nameShown), ...priceOf(key ?? undefined) }),
    ),
    types: listOf(
      runs.filter((run) => run.kind === 'helper').map((run) => whole(run, run.agentType)),
      (key) => ({ name: named(key, nameShown) }),
    ),
    folders: listOf(
      runs.map((run) => whole(run, folderOf(run))),
      (key) => ({ name: typeof key === 'string' ? folderName(key, places) : keyText(key) }),
    ),
  }
}

// ---------------------------------------------------------------------------
// the file of numbers

/** the numbers of one model of a run, in one pass over its requests, and what its line in the file has: the token sums
 * that price it again with other prices */
function modelNumbers(run: Run, model: string | undefined, requests: readonly RunRequest[]) {
  const { readPrice: price, isAssumed } = priceOf(model)
  const isHelper = run.kind === 'helper'
  const own = asItWas(run)
  const stats = emptyStats()
  const tokens = { read: 0, write5m: 0, write1h: 0, more5m: 0, more1h: 0 }
  const pinged = { morePings: 0, pinged: 0, pingedThen: 0 }
  for (const request of requests) {
    stats.days.add(Math.floor(request.start / DAY_MS))
    stats.requests += 1
    if (request.wait) {
      stats.waits += 1
      stats.lostWaits += Number(request.wait.isLost)
      stats.lostTokens += request.wait.lost
    }
    const five = movedBy(run, request, '5m', price)
    const hour = movedBy(run, request, '1h', price)
    const pings = movedBy(run, request, 'pings', price)
    const now = own === '5m' ? five : own === '1h' ? hour : movedBy(run, request, own, price)
    stats.at['5m'] += costWith('5m', request, five, price)
    stats.at['1h'] += costWith('1h', request, hour, price)
    stats.at.pings += costWith('pings', request, pings, price)
    stats.now += costWith(own, request, now, price)
    tokens.read += request.read
    tokens[request.ttl === '5m' ? 'write5m' : 'write1h'] += request.write
    tokens.more5m += five.more
    tokens.more1h += hour.more
    pinged.morePings += pings.more
    pinged.pinged += pings.pings
    pinged.pingedThen += now.pings
  }
  const line = {
    model: model === undefined ? null : nameShown(model),
    readPrice: price,
    isAssumed,
    requests: stats.requests,
    ...tokens,
    ...(isHelper ? pinged : {}),
  }
  return { key: model, stats, line }
}

/** a run's numbers, and those of each of its models */
type Measured = { stats: Stats; models: ReturnType<typeof modelNumbers>[] }

function measured(run: Run): Measured {
  const models = [...byModel(run)].map(([model, requests]) => modelNumbers(run, model, requests))
  const stats = emptyStats()
  for (const model of models) addStats(stats, model.stats)
  return { stats, models }
}

const statsOf = (run: Run): Stats => measured(run).stats

/** the report's rows and the file's parts from one count of the runs, which can hold more than a million requests. the
 * counting is done here, once. each of the two only adds up */
export function measureRuns(runs: readonly Run[], places: Places) {
  const numbers = new Map(runs.map((run) => [run, measured(run)]))
  return {
    analysis: () => analysisFrom(runs, places, numbers),
    numbers: (audit: Audit) => partsFrom(runs, places, audit, numbers),
  }
}

/** one run as the file has it. no id of a message and no path of a log */
function runLine(run: Run, folder: Key, places: Places, { stats, models }: Measured) {
  const isHelper = run.kind === 'helper'
  return {
    kind: run.kind,
    ttl: run.ttl,
    start: new Date(run.start).toISOString(),
    end: new Date(run.end).toISOString(),
    days: [...stats.days].sort((a, b) => a - b).map((day) => dayOf(day * DAY_MS)),
    folder: typeof folder === 'string' ? pathShown(folder, places) : folder === null ? TEMPORARY : null,
    ...(isHelper ? { agentType: run.agentType === undefined ? null : nameShown(run.agentType) } : {}),
    requests: stats.requests,
    waits: stats.waits,
    lostWaits: stats.lostWaits,
    lostTokens: stats.lostTokens,
    costs: {
      asItWas: stats.now / COST_UNITS,
      fiveMinutes: stats.at['5m'] / COST_UNITS,
      oneHour: stats.at['1h'] / COST_UNITS,
      ...(isHelper ? { withPings: stats.at.pings / COST_UNITS } : {}),
    },
    models: models.map((model) => model.line),
  }
}

type Audit = { until: number; days: number }

/** the file of numbers in its parts, since one write takes no more than `PART_BYTES`: in each a line of JSON for the
 * audit, then one for each run, never cut. the audit's time tells a report whether a part is its own */
export function numbersOf(runs: readonly Run[], places: Places, audit: Audit): string[] {
  return measureRuns(runs, places).numbers(audit)
}

function partsFrom(runs: readonly Run[], places: Places, { until, days }: Audit, numbers: Map<Run, Measured>): string[] {
  const folderOf = folderKeys(runs, places)
  const encoder = new TextEncoder()
  const first = (part: number, parts: number) =>
    `${JSON.stringify({ audit: new Date(until).toISOString(), days, runs: runs.length, part, parts })}\n`
  // how many parts there are is known at the end. there are never more than runs, so no first line is longer than this one
  const room = PART_BYTES - encoder.encode(first(runs.length, runs.length)).length
  const parts: string[][] = [[]]
  let size = 0
  for (const run of runs) {
    const line = `${JSON.stringify(runLine(run, folderOf(run), places, numbers.get(run)!))}\n`
    const bytes = encoder.encode(line).length
    if (size + bytes > room && size > 0) {
      parts.push([])
      size = 0
    }
    parts.at(-1)!.push(line)
    size += bytes
  }
  return parts.map((lines, i) => first(i + 1, parts.length) + lines.join(''))
}

// ---------------------------------------------------------------------------
// what is in force

export type CacheVariable =
  | 'FORCE_PROMPT_CACHING_5M'
  | 'CLAUDE_CODE_PROMPT_CACHE_TTL'
  | 'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL'
  | 'ENABLE_PROMPT_CACHING_1H'
  | 'DISABLE_PROMPT_CACHING'
export type Source = 'policy' | 'flag' | 'local' | 'project' | 'user'
export type CacheValues = {
  env: Record<CacheVariable, string | null | undefined>
  settings: Record<Source, { promptCacheTtl?: unknown; subagentPromptCacheTtl?: unknown } | null>
}
export type Level = CacheVariable | Source | 'default'
export type Deciding = { level: Level; ttl?: Ttl }
export type InForce = { isOff: boolean; main: Deciding; others: Deciding; unread: Level[] }

const SOURCES: readonly Source[] = ['policy', 'flag', 'local', 'project', 'user']

/** the two lifetimes, each with the variable and the settings key of its own */
const LIFETIMES = {
  main: { variable: 'CLAUDE_CODE_PROMPT_CACHE_TTL', key: 'promptCacheTtl' },
  others: { variable: 'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL', key: 'subagentPromptCacheTtl' },
} as const

const isOn = (value: string | null | undefined): boolean => /^(1|true|yes|on)$/i.test(value ?? '')

const lifetime = (value: unknown): Ttl | undefined => (value === '5m' || value === '1h' ? value : undefined)

/** the first level that is set decides. a wrong value counts as not set at its own level only */
function decidingOf({ env, settings }: CacheValues, of: keyof typeof LIFETIMES): Deciding {
  const { variable, key } = LIFETIMES[of]
  const levels: [Level, Ttl | undefined][] = [
    ['FORCE_PROMPT_CACHING_5M', isOn(env.FORCE_PROMPT_CACHING_5M) ? '5m' : undefined],
    [variable, lifetime(env[variable])],
    ...SOURCES.map((source): [Level, Ttl | undefined] => [source, lifetime(settings[source]?.[key])]),
    ['ENABLE_PROMPT_CACHING_1H', isOn(env.ENABLE_PROMPT_CACHING_1H) ? '1h' : undefined],
  ]
  const [level, ttl] = levels.find(([, value]) => value !== undefined) ?? ['default' as const, undefined]
  return ttl === undefined ? { level } : { level, ttl }
}

export function inForce(values: CacheValues): InForce {
  const failed = (...names: CacheVariable[]) => names.filter((name) => values.env[name] === null)
  return {
    isOff: isOn(values.env.DISABLE_PROMPT_CACHING),
    main: decidingOf(values, 'main'),
    others: decidingOf(values, 'others'),
    // in the order of the levels, the switch that turns caching off last
    unread: [
      ...failed('FORCE_PROMPT_CACHING_5M', LIFETIMES.main.variable, LIFETIMES.others.variable),
      ...SOURCES.filter((source) => values.settings[source] === null),
      ...failed('ENABLE_PROMPT_CACHING_1H', 'DISABLE_PROMPT_CACHING'),
    ],
  }
}

// ---------------------------------------------------------------------------
// the texts that answer a call

/** a whole number with a comma between thousands */
const counted = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',')

/** a count with its word: one of a thing is written in the singular */
const things = (n: number, one: string, many: string): string => `${counted(n)} ${n === 1 ? one : many}`

/** the unit is chosen before the rounding, which takes a half up. no comma */
function size(bytes: number): string {
  if (bytes < 1_000_000) return 'less than 1 MB'
  if (bytes < 1_000_000_000) return `${Math.round(bytes / 1_000_000)} MB`
  return `${(Math.round(bytes / 100_000_000) / 10).toFixed(1)} GB`
}

type LookCounts = { days: number; logs: number; bytes: number; unlisted: number; isTyped: boolean }

export function lookText(input: LookCounts & { places: Places & { config: string } }): string {
  const { days, logs, bytes, unlisted, isTyped, places } = input
  const window = `in the last ${things(days, 'day', 'days')}`
  const lines = [
    logs === 0
      ? `No session log was modified ${window}.`
      : `${things(logs, 'session log was', 'session logs were')} modified ${window}, ${size(bytes)} in all. ` +
        'None was opened: only names, sizes and dates were looked at.',
  ]
  if (unlisted > 0)
    lines.push(`${things(unlisted, 'folder could not be listed: its', 'folders could not be listed: their')} logs are not counted.`)
  // CLAUDE_CONFIG_DIR can move both, so the user is told the real places
  if (logs > 0)
    lines.push(
      `Where: ${quotedPath(`${places.config}/projects`, places)}, the logs of all projects on this computer. ` +
        `The user's settings file: ${quotedPath(`${places.config}/settings.json`, places)}.`,
    )
  lines.push(
    logs === 0
      ? 'Tell the user that there is nothing to read, and stop.'
      : isTyped
        ? 'Use the text in the skill\'s "Ask first" to tell the user these numbers and places, what `analyze` will read, ' +
          'what of it reaches you, and where a change can go. Ask for an OK in your reply and end your turn. Call `analyze` only after a yes.'
        : 'The user has not typed /agent-keepalive optimize in this session, so `analyze` is refused: ask the user to type it.',
  )
  return lines.join('\n')
}

const WHAT: Readonly<Record<Source, string>> = {
  policy: 'the managed settings',
  flag: 'the settings given with --settings',
  local: "the project's local settings file",
  project: "the project's settings file",
  user: "the user's settings file",
}
const MANAGED = 'Only whoever manages the managed settings can change it.'

const isSource = (level: Level): level is Source => (SOURCES as readonly Level[]).includes(level)

/** what a level is, without the key that a settings file sets it with */
const whatOf = (level: Level): string => (isSource(level) ? WHAT[level] : `the environment variable ${level}`)

/** `<in force>`: the value and where it comes from */
function inForceText({ level, ttl }: Deciding, key: string): string {
  if (ttl === undefined)
    return "the default, which depends on how the use is billed; the lifetime in use in the report's table shows what it was"
  return `${ttl}, from ${isSource(level) ? `${key} in ` : ''}${whatOf(level)}`
}

/** the path of a file as it is written: cleaned as a folder's path, but not cut */
const quotedPath = (path: string, places: Places): string => `"${cleaned(path, places)}"`

const unreadLine = ({ unread }: InForce): string[] =>
  unread.length === 0 ? [] : [`Could not be read, and counted as not set: ${unread.map(whatOf).join(', ')}.`]

const AGENT_FILE =
  "An agent's own file can decide for that agent, with cacheTtl under experimental. The plugin does not read agent files."

/** in every answer: Claude then has the settings' names also when it cannot reach the documentation */
const LOOKED_AT =
  'The places that the plugin looked at, the first that is set decides. For the main conversation: ' +
  'FORCE_PROMPT_CACHING_5M, CLAUDE_CODE_PROMPT_CACHE_TTL, promptCacheTtl in the settings, ENABLE_PROMPT_CACHING_1H. ' +
  'For everything else: FORCE_PROMPT_CACHING_5M, CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL, subagentPromptCacheTtl in the ' +
  "settings, an agent's own file (not read), ENABLE_PROMPT_CACHING_1H. \"The settings\" are, in this order: the managed " +
  "ones, those given with --settings, the project's local file, the project's file, the user's file."

export function settingsText(force: InForce, places: Places): string {
  const line = (of: keyof typeof LIFETIMES, label: string) =>
    `${label}: ${inForceText(force[of], LIFETIMES[of].key)}.${force[of].level === 'policy' ? ` ${MANAGED}` : ''}`
  // an agent's own file stands below the variables of a lifetime and the settings, and above these two
  const canAgentFileDecide = force.others.level === 'ENABLE_PROMPT_CACHING_1H' || force.others.level === 'default'
  const file = places.config === undefined ? undefined : quotedPath(`${places.config}/settings.json`, places)
  return [
    ...(force.isOff ? ['Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.'] : []),
    line('main', 'Main conversation, headless runs too'),
    line('others', 'Everything else, helpers too'),
    ...(canAgentFileDecide ? [AGENT_FILE] : []),
    ...(file === undefined ? [] : [`The user's settings file: ${file}.`]),
    ...unreadLine(force),
    LOOKED_AT,
  ].join('\n')
}

type Report = {
  days: number
  since: number
  until: number
  logs: number
  unread: { logs: number; folders: number; rows: number }
  neverWrote: number
  analysis: Analysis
  /** the parts of the file of numbers that were written: absent when one could not be */
  files?: string[]
  force: InForce
  places: Places
}

const WORDS: Readonly<Record<Ttl, string>> = { '5m': '5 minutes', '1h': '1 hour' }
const KINDS: Readonly<Record<Kind, string>> = {
  main: 'Main conversations',
  'headless-5m': 'Headless runs, 5 minutes',
  'headless-1h': 'Headless runs, 1 hour',
  helpers: 'Helpers',
}

/** tokens in millions with one decimal, a half up. above 0 and below 100,000 they are `<0.1M` */
function millions(tokens: number): string {
  if (tokens === 0) return '0'
  if (tokens < 100_000) return '<0.1M'
  const tenths = Math.round(tokens / 100_000)
  return `${counted(Math.floor(tenths / 10))}.${tenths % 10}M`
}

/** a cost, which is counted in fortieths */
const written = (cost: number): string => millions(cost / COST_UNITS)

/** the cells that each table ends with */
function numberCells({ runs, requests, waits, lostWaits, lostTokens, days, now, at }: Row): string[] {
  const { '5m': short, '1h': hour } = runs
  return [
    short && hour ? `${WORDS['5m']} (${counted(short)}), ${WORDS['1h']} (${counted(hour)})` : WORDS[hour ? '1h' : '5m'],
    counted(short + hour),
    counted(requests),
    counted(waits),
    counted(lostWaits),
    millions(lostTokens),
    counted(days),
    written(now),
    written(at['5m']),
    written(at['1h']),
    at.pings === undefined ? '-' : written(at.pings),
  ]
}

const NUMBER_TITLES: readonly string[] = [
  'Lifetime in use',
  'Runs',
  'Requests',
  'Waits',
  'Lost',
  'Written again',
  'Days',
  'As it was',
  'At 5 minutes',
  'At 1 hour',
  'At 5 minutes with pings',
]

/** a table of rows. `titles` head the columns that name a row, and `naming` gives their cells */
function table(rows: readonly Row[], titles: readonly string[], naming: (row: Row) => string[]): string[] {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`
  const head = ['Kind of runs', ...titles, ...NUMBER_TITLES]
  return [
    line(head),
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((row) => line([KINDS[row.kind], ...naming(row), ...numberCells(row)])),
  ]
}

/** a bar in a name must not end its cell */
const nameCell = ({ name }: Row): string => name!.replaceAll('|', '\\|')

/** a list under its heading, with the line on what is not shown. a list with no row is left out */
function section(
  heading: string,
  note: readonly string[],
  { rows, rest }: List,
  titles: readonly string[],
  naming: (row: Row) => string[],
): string[] {
  if (rows.length === 0) return []
  const amount = written(rest.cost)
  const more =
    rest.rows === 1
      ? `1 more row, which cost less, is not shown: ${amount}.`
      : `${counted(rest.rows)} more rows, which cost less, are not shown: ${amount} together.`
  const { assumed = [] } = rest
  const others = assumed.length > LIST_ROWS ? ` and ${counted(assumed.length - LIST_ROWS)} more` : ''
  const prices =
    assumed.length === 0 ? '' : ` The read price of these is assumed, 0.1: ${assumed.slice(0, LIST_ROWS).join(', ')}${others}.`
  return ['', `## ${heading}`, '', ...note, ...table(rows, titles, naming), ...(rest.rows === 0 ? [] : ['', more + prices])]
}

/** the tables with the sentences on them, or what stands in their place with no run */
function tables({ analysis: { kinds, models, types, folders }, neverWrote }: Report): string[] {
  const never = `${things(neverWrote, 'run never wrote to the cache and is', 'runs never wrote to the cache and are')} in no row.`
  if (kinds.length === 0) return [`There is no run in the window that wrote to the cache. ${never}`]
  const modelNote = [
    'For every model a 5-minute write is 1.25 and a 1-hour write 2. A read price is "assumed" when the plugin does not ' +
      'know the model. A run with two models is in the row of each.',
    '',
  ]
  return [
    ...table(kinds, [], () => []),
    '',
    `A wait is 5 minutes or more between two requests of one run. It is lost when the cache was gone after it. ${never}`,
    '',
    'Days are the different calendar days (UTC) on which there were requests. "As it was" is each run at its own lifetime. ' +
      '"At 5 minutes" is without pings, for helpers too. "With pings" is an estimate of this plugin\'s pings, one for each ' +
      `${DEFAULT_CONFIG.pingAfterStartMs / 1000} seconds of a wait. A helper's wait on 5 minutes that was not lost was kept ` +
      'by pings, and "As it was" counts them.',
    ...section('By model', modelNote, models, ['Model', 'Read price'], (row) => [
      nameCell(row),
      `${row.readPrice}${row.isAssumed ? ', assumed' : ''}`,
    ]),
    ...section('By agent type', [], types, ['Agent type'], (row) => [nameCell(row)]),
    ...section('By project folder', [], folders, ['Folder'], (row) => [nameCell(row)]),
  ]
}

/** what the report says of the file of numbers. its audit's time tells Claude whether a file is this report's */
function fileLines({ files, until, analysis, places }: Report): string[] {
  if (files === undefined) return ['It could not be written. If one is there, it is of an earlier audit: do not use it.']
  const names = files.map((file) => quotedPath(file, places))
  const time = new Date(until).toISOString()
  const count = things(analysis.runs, 'run', 'runs')
  return [
    names.length === 1
      ? `${names[0]} has the audit in its first line, ${time}, and then one line of JSON for each run, ${count}. If the ` +
        'first line has another time, the file is of another audit: do not use it. The next audit writes over it.'
      : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} have the audit in the first line of each, ${time}, and then ` +
        `one line of JSON for each run, ${count} in all. If the first line of one has another time, it is of another ` +
        'audit: do not use it. The next audit writes over them.',
    '',
    'Its costs are in weighted tokens. To price a choice with other ratios, add up over the `models` of a run: write ' +
      'price * (write5m + write1h + more) + read price * (read - more + pings). At 5 minutes: more5m, no pings. At 1 ' +
      'hour: more1h, no pings. With pings: morePings, and pinged. A helper on 5 minutes as it was: 0, and pingedThen.',
  ]
}

export function reportText(input: Report): string {
  const { days, since, until, logs, unread, force, places } = input
  return [
    `# Prompt cache lifetime: the last ${things(days, 'day', 'days')}`,
    '',
    `From ${dayOf(since)} to ${dayOf(until)} (UTC), ${things(logs, 'session log', 'session logs')}. ` +
      'The costs are those of the cache alone, its writes and its reads, in weighted tokens (1 is one uncached input token).',
    '',
    ...tables(input),
    '',
    "## In force now, in this session's folder",
    '',
    settingsText(force, places),
    '',
    '## The file of numbers',
    '',
    ...fileLines(input),
    '',
    '## What this report cannot see',
    '',
    '- Runs that keep no log (--bare, --no-session-persistence).',
    '- Logs that Claude Code has removed (cleanupPeriodDays, 30 days by default).',
    '- Logs of other computers and of cloud sessions.',
    `- What could not be read: ${things(unread.logs, 'log', 'logs')}, ${things(unread.folders, 'folder', 'folders')}, ` +
      `${things(unread.rows, 'row', 'rows')}.`,
    '- The costs are estimates in API price ratios. They change only what the lifetime changes.',
  ].join('\n')
}

// the core of `/agent-keepalive optimize`: pure functions over plain data. no
// `$`, no clock, no I/O. docs/design.md, "The optimize command", is the
// specification, and "The interface" there lists the exports.

import { DEFAULT_CONFIG, readPrice } from './index'
import type { Ttl } from './index'

/** one answer of `$.fs.read` holds no more */
export const RANGE_BYTES = 4_194_304
/** costs are whole numbers of fortieths of a weighted token: each price is then a whole number, and so each limit is exact */
export const COST_UNITS = 40

// ---------------------------------------------------------------------------
// the tool, the command and the OK

export const TOOL: { name: string; description: string; inputSchema: Record<string, unknown>; isDeferred: boolean } = {
  name: 'optimize',
  description:
    "Advice on the prompt cache lifetime for /agent-keepalive optimize, from the numbers in this computer's session logs. " +
    'Use it only as that skill says. `look` counts the session logs of the last `days` days: names, sizes and dates only, ' +
    'it opens none. `analyze` reads the logs of the last `look` and returns the report. It is refused until the user has ' +
    'answered after that `look`: tell the user what will be read, ask for an OK and end your turn. `settings` says which ' +
    'prompt cache lifetime is in force and what decides it.',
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

const COMMANDS: readonly string[] = ['agent-keepalive', 'agent-keepalive:agent-keepalive']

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

/** a path with the home folder written as `~`, and with no control character and no double quote */
function cleaned(path: string, { home }: Places): string {
  const short = home !== undefined && isWithin(compared(path), compared(home)) ? `~${path.slice(home.length)}` : path
  return short.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '?').replaceAll('"', "'")
}

/** a path of more than 200 characters (code points) keeps its first 99 and its last 100 */
function cut(path: string): string {
  // a code point has at most two code units, so these hold more than 200 if the path does
  const head = [...path.slice(0, 402)]
  if (head.length <= 200) return path
  return `${head.slice(0, 99).join('')}…${[...path.slice(-200)].slice(-100).join('')}`
}

export function folderName(path: string, places: Places): string {
  return isTemporary(path, places) ? TEMPORARY : `"${cut(cleaned(path, places))}"`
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
  return {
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
  // the line whose newline has not come: its pieces, and its length, kept or not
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
export type RunRequest = { id: string; ttl: Ttl; model?: string; read: number; write: number; wait?: Wait }
export type Run = { path: string; kind: 'main' | 'headless' | 'helper'; ttl: Ttl; folder?: string; requests: RunRequest[] }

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
 * still gives the run its folder and lifetime, and stands before the next one */
function runOf(
  path: string,
  kind: Run['kind'],
  requests: readonly LogRequest[],
  owners: ReadonlyMap<string, string>,
): Run | 'never-wrote' | undefined {
  const isOwned = (request: LogRequest) => owners.get(request.id) === path
  if (!requests.some(isOwned)) return undefined
  const ttls = lifetimesOf(requests)
  if (ttls === undefined) return 'never-wrote'
  const folder = requests[0]?.cwd
  return {
    path,
    kind,
    ttl: ttls.last,
    ...(folder === undefined ? {} : { folder }),
    requests: requests.flatMap((request, i) => {
      if (!isOwned(request)) return []
      const { id, model, read, write } = request
      const wait = i === 0 ? undefined : waitBetween(requests[i - 1]!, request, ttls.each[i - 1]!)
      return [{ id, ttl: ttls.each[i]!, model, read, write, ...(wait ? { wait } : {}) }]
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
/** the most pings that a wait gets, by the read price in fortieths: ceil((1.25 - p) / p), without a division */
const GIVE_UP: Readonly<Record<number, number>> = { 1: 49, 2: 24, 4: 12 }

/** what a choice adds to a request for the wait before it */
function waitCost(wait: Wait, read: number, choice: Choice, price: number): number {
  const { ms, cached, before, isLost, lost } = wait
  // what the second request read of what was in the cache
  const reread = Math.min(read, cached)
  if (choice === '5m') return !isLost && before === '1h' ? (WRITE_5M - price) * reread : 0
  if (choice === '1h') {
    if (before === '1h') return 0
    if (isLost) return ms < HOUR_MS ? -(WRITE_1H - price) * lost : 0
    // kept for an hour or longer: pings kept it, and one hour would not have
    return ms >= HOUR_MS ? (WRITE_1H - price) * reread : 0
  }
  const pings = Math.floor(ms / DEFAULT_CONFIG.pingAfterStartMs)
  const most = GIVE_UP[price]!
  if (pings > most) return most * price * cached + (isLost ? 0 : (WRITE_5M - price) * reread)
  const isSaved = isLost && (before !== '1h' || ms >= HOUR_MS)
  return pings * price * cached - (isSaved ? (WRITE_5M - price) * lost : 0)
}

/** the cost of a run's cache, its writes and its reads, under one choice: in fortieths of a weighted token */
export function costOf(run: Run, choice: Choice): number {
  const write = choice === '1h' ? WRITE_1H : WRITE_5M
  return run.requests.reduce((sum, request) => {
    const price = readPrice(request.model) * COST_UNITS
    const wait = request.wait ? waitCost(request.wait, request.read, choice, price) : 0
    return sum + write * request.write + price * request.read + wait
  }, 0)
}

/** the cost at the run's own lifetime: for a helper on five minutes, with this plugin's pings */
export function costNow(run: Run): number {
  return costOf(run, run.ttl === '1h' ? '1h' : run.kind === 'helper' ? 'pings' : '5m')
}

// ---------------------------------------------------------------------------
// the advice

export type Advice = {
  verdict: 'change' | 'small' | 'cheapest' | 'tie'
  to: Ttl
  cost: number
  saving: number
  exceptions: { folder: string; saving: number }[]
}
export type Group = {
  name: 'main' | 'headless-5m' | 'headless-1h' | 'helpers'
  runs: { '5m': number; '1h': number }
  requests: number
  waits: number
  lostWaits: number
  lostTokens: number
  now: number
  at: { '5m'?: number; '1h': number; pings?: number }
  advice: Advice
}
export type Analysis = { groups: Group[]; headless?: { now: number; then: number } }

const sum = <T>(items: readonly T[], of: (item: T) => number): number => items.reduce((total, item) => total + of(item), 0)

/** 5% of the cost or more, and more than nothing */
const isWorth = (saving: number, cost: number): boolean => saving > 0 && 20 * saving >= cost

const verdictOf = (saving: number, now: number): Advice['verdict'] =>
  saving <= 0 ? 'cheapest' : isWorth(saving, now) ? 'change' : 'small'

/** main conversations and helpers: one lifetime for all of them, the cheaper */
function oneLifetime(now: number, short: number, hour: number): Advice {
  const cost = Math.min(short, hour)
  const saving = now - cost
  const verdict = short === hour ? 'tie' : verdictOf(saving, now)
  return { verdict, to: hour < short ? '1h' : '5m', cost, saving, exceptions: [] }
}

const otherThan = (ttl: Ttl): Ttl => (ttl === '5m' ? '1h' : '5m')

/** the lifetime in use in a group of headless runs */
const inUseOf = (name: Group['name']): Ttl => (name === 'headless-1h' ? '1h' : '5m')

/** the runs of one folder, or of all temporary folders (no path), with their cost at both lifetimes */
type Folder = { path: string | null; '5m': number; '1h': number }

/** a run with no folder is in none: nobody could act on it */
function foldersOf(runs: readonly Run[], places: Places): Folder[] {
  const folders = new Map<string | null, Folder>()
  for (const run of runs) {
    if (run.folder === undefined) continue
    const path = isTemporary(run.folder, places) ? null : run.folder
    // a folder on a drive can have several spellings. the smallest is shown, whatever the order of the runs
    const key = path !== null && isOnDrive(path) ? compared(path) : path
    const folder = folders.get(key) ?? { path, '5m': 0, '1h': 0 }
    if (path !== null && folder.path !== null && byCodeUnits(path, folder.path) < 0) folder.path = path
    folder['5m'] += costOf(run, '5m')
    folder['1h'] += costOf(run, '1h')
    folders.set(key, folder)
  }
  return [...folders.values()]
}

type Exception = { path: string | null; saving: number }

/** the largest saving first, then by path, and the temporary folders last */
const bySaving = (a: Exception, b: Exception): number =>
  b.saving - a.saving || Number(a.path === null) - Number(b.path === null) || byCodeUnits(a.path ?? '', b.path ?? '')

/** headless runs: one lifetime for the group, with at most five folders on the other one */
function withExceptions(
  runs: readonly Run[],
  now: number,
  at: Record<Ttl, number>,
  inUse: Ttl,
  places: Places,
): Advice {
  const folders = foldersOf(runs, places)
  const resultAt = (base: Ttl) => {
    const other = otherThan(base)
    const exceptions = folders
      .filter((folder) => isWorth(folder[base] - folder[other], folder[base]))
      .map((folder) => ({ path: folder.path, saving: folder[base] - folder[other] }))
      .sort(bySaving)
      .slice(0, 5)
    return { base, exceptions, cost: at[base] - sum(exceptions, (exception) => exception.saving) }
  }
  // the cheaper result, then the one with fewer exceptions, then the one whose base is the lifetime in use
  const first = resultAt(inUse)
  const second = resultAt(otherThan(inUse))
  const isSecond = (second.cost - first.cost || second.exceptions.length - first.exceptions.length) < 0
  const best = isSecond ? second : first
  const saving = now - best.cost
  const verdict = verdictOf(saving, now)
  const exceptions = verdict === 'change' ? best.exceptions : []
  return {
    verdict,
    to: best.base,
    cost: best.cost,
    saving,
    exceptions: exceptions.map(({ path, saving }) => ({ folder: path === null ? TEMPORARY : folderName(path, places), saving })),
  }
}

function groupOf(name: Group['name'], runs: readonly Run[], places: Places): Group {
  const isHelpers = name === 'helpers'
  const now = sum(runs, costNow)
  // five minutes, which for helpers is five minutes with pings, and one hour
  const short = sum(runs, (run) => costOf(run, isHelpers ? 'pings' : '5m'))
  const hour = sum(runs, (run) => costOf(run, '1h'))
  const requests = runs.flatMap((run) => run.requests)
  const waits = requests.flatMap((request) => (request.wait ? [request.wait] : []))
  return {
    name,
    runs: { '5m': runs.filter((run) => run.ttl === '5m').length, '1h': runs.filter((run) => run.ttl === '1h').length },
    requests: requests.length,
    waits: waits.length,
    lostWaits: waits.filter((wait) => wait.isLost).length,
    lostTokens: sum(waits, (wait) => wait.lost),
    now,
    at: isHelpers ? { '1h': hour, pings: short } : { '5m': short, '1h': hour },
    advice:
      name === 'main' || isHelpers
        ? oneLifetime(now, short, hour)
        : withExceptions(runs, now, { '5m': short, '1h': hour }, inUseOf(name), places),
  }
}

/** the four groups, in the table's order */
const GROUPS: readonly [Group['name'], (run: Run) => boolean][] = [
  ['main', (run) => run.kind === 'main'],
  ['headless-5m', (run) => run.kind === 'headless' && run.ttl === '5m'],
  ['headless-1h', (run) => run.kind === 'headless' && run.ttl === '1h'],
  ['helpers', (run) => run.kind === 'helper'],
]

export function adviceOf(runs: readonly Run[], places: Places): Analysis {
  const groups = GROUPS.flatMap(([name, isMember]) => {
    const members = runs.filter(isMember)
    return members.length > 0 ? [groupOf(name, members, places)] : []
  })
  const main = groups.find((group) => group.name === 'main')
  const headless = runs.filter((run) => run.kind === 'headless')
  if (main?.advice.verdict !== 'change' || headless.length === 0) return { groups }
  // the setting for main conversations covers headless runs too
  const { to } = main.advice
  return { groups, headless: { now: sum(headless, costNow), then: sum(headless, (run) => costOf(run, to)) } }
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

/** the levels that a change of the user's settings file overrides, or is */
const BELOW: readonly Level[] = ['user', 'ENABLE_PROMPT_CACHING_1H', 'default']

export function offerOf(to: Ttl, deciding: Deciding): 'offer' | 'in-force' | 'above' {
  if (deciding.ttl === to) return 'in-force'
  return BELOW.includes(deciding.level) ? 'offer' : 'above'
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

export function lookText(input: { days: number; logs: number; bytes: number; unlisted: number; isTyped: boolean }): string {
  const { days, logs, bytes, unlisted, isTyped } = input
  const window = `in the last ${things(days, 'day', 'days')}`
  const lines = [
    logs === 0
      ? `No session log was modified ${window}.`
      : `${things(logs, 'session log was', 'session logs were')} modified ${window}, ${size(bytes)} in all. ` +
        'None was opened: only names, sizes and dates were looked at.',
  ]
  if (unlisted > 0)
    lines.push(`${things(unlisted, 'folder could not be listed: its', 'folders could not be listed: their')} logs are not counted.`)
  lines.push(
    logs === 0
      ? 'Tell the user that there is nothing to read, and stop.'
      : isTyped
        ? 'Tell the user these numbers, what `analyze` will read and what of it reaches you. ' +
          'Ask for an OK in your reply and end your turn. Call `analyze` only after a yes.'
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

/** the user's settings file as it is written: cleaned as a folder's path, but not cut */
const settingsFile = (places: Places): string | undefined =>
  places.config === undefined ? undefined : `"${cleaned(`${places.config}/settings.json`, places)}"`

const unreadLine = ({ unread }: InForce): string[] =>
  unread.length === 0 ? [] : [`Could not be read, and counted as not set: ${unread.map(whatOf).join(', ')}.`]

export function settingsText(force: InForce, places: Places): string {
  const line = (of: keyof typeof LIFETIMES, label: string) =>
    `${label}: ${inForceText(force[of], LIFETIMES[of].key)}.${force[of].level === 'policy' ? ` ${MANAGED}` : ''}`
  const file = settingsFile(places)
  return [
    ...(force.isOff ? ['Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.'] : []),
    line('main', 'Main conversation'),
    line('others', 'Everything else, helpers too'),
    ...(file === undefined ? [] : [`The user's settings file: ${file}.`]),
    ...unreadLine(force),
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
  force: InForce
  places: Places
}

const WORDS: Readonly<Record<Ttl, string>> = { '5m': '5 minutes', '1h': '1 hour' }
const KINDS: Readonly<Record<Group['name'], string>> = {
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

function tableRow({ name, runs, requests, waits, lostWaits, lostTokens, now, at }: Group): string {
  const { '5m': short, '1h': hour } = runs
  const choice = (cost: number | undefined) => (cost === undefined ? '-' : written(cost))
  const cells = [
    KINDS[name],
    short && hour ? `${WORDS['5m']} (${counted(short)}), ${WORDS['1h']} (${counted(hour)})` : WORDS[hour ? '1h' : '5m'],
    counted(short + hour),
    counted(requests),
    counted(waits),
    counted(lostWaits),
    millions(lostTokens),
    written(now),
    choice(at['5m']),
    choice(at['1h']),
    choice(at.pings),
  ]
  return `| ${cells.join(' | ')} |`
}

const table = (groups: readonly Group[]): string[] => [
  '| Kind of runs | Lifetime in use | Runs | Requests | Waits | Lost | Written again | Cost now | At 5 minutes | At 1 hour | At 5 minutes with pings |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  ...groups.map(tableRow),
]

/** the first line of a group's recommendation */
function headline({ name, now, advice }: Group): string {
  const { verdict, to, saving, exceptions } = advice
  const start = `- ${KINDS[name]}:`
  if (verdict === 'tie') return `${start} change nothing. The two choices cost the same.`
  if (verdict === 'cheapest') return `${start} change nothing. No other choice costs less.`
  // the percent is rounded down, so that 4.97% never looks like 5%
  const amount = `${written(saving)} (${(Math.floor((1000 * saving) / now) / 10).toFixed(1)}%)`
  if (verdict === 'small') return `${start} change nothing. The best change would save about ${amount}, less than 5%.`
  let choice = WORDS[to]
  if (exceptions.length > 0) choice += `, and ${WORDS[otherThan(to)]} in the folders below`
  else if (name === 'helpers' && to === '5m') choice += ", with this plugin's pings"
  return `${start} ${choice}. It saves about ${amount}.`
}

/** what stands under a change for main conversations or helpers */
function settingLines({ name, advice: { to } }: Group, { analysis, force, places }: Report): string[] {
  const of = name === 'main' ? 'main' : 'others'
  const { key } = LIFETIMES[of]
  const deciding = force[of]
  const offer = offerOf(to, deciding)
  const file = settingsFile(places)
  const lines = [`In force now: ${inForceText(deciding, key)}.`]
  if (offer === 'in-force') lines.push(`No change is needed: ${to} is in force already. The window still holds older runs.`)
  else if (offer === 'above')
    lines.push(
      "No change is offered: a change of the user's settings file has no effect, because something above it decides." +
        (deciding.level === 'policy' ? ` ${MANAGED}` : ''),
    )
  else lines.push(`The change: "${key}": "${to}" in the user's settings file${file === undefined ? '' : `, ${file}`}.`)
  if (name === 'helpers')
    lines.push(
      'This setting covers every request outside the main conversation.' +
        (to === '1h' ? ' With 1 hour the pings stop by themselves.' : ''),
    )
  else if (analysis.headless)
    lines.push(
      "This setting covers headless runs too, where they read the user's settings: the cost of all of them would go " +
        `from ${written(analysis.headless.now)} to ${written(analysis.headless.then)}.`,
    )
  return lines
}

/** what stands under a change for headless runs: the folders, and the line for what starts the runs */
function headlessLines({ name, advice: { to, exceptions } }: Group): string[] {
  const other = otherThan(to)
  const line = (ttl: Ttl) => `${LIFETIMES.main.variable}=${ttl}`
  const change =
    exceptions.length === 0
      ? `${line(to)} in what starts the runs.`
      : to === inUseOf(name)
        ? `${line(other)} in what starts the runs in these folders.`
        : `${line(to)} in what starts the runs, and ${line(other)} for these folders.`
  return [
    ...exceptions.map(({ folder, saving }) => `${WORDS[other]} in ${folder}: saves about ${written(saving)}.`),
    `The change: ${change} The user's settings do not reach a run with --bare, or with --setting-sources that leaves the user's out.`,
  ]
}

function recommendations(input: Report): string[] {
  const { analysis, force } = input
  const unread = unreadLine(force).flatMap((line) => [line, ''])
  if (force.isOff)
    return [...unread, 'Prompt caching is off (the environment variable DISABLE_PROMPT_CACHING is set), so there is no advice.']
  const entry = (group: Group): string[] => {
    if (group.advice.verdict !== 'change') return [headline(group)]
    const isOneSetting = group.name === 'main' || group.name === 'helpers'
    const under = isOneSetting ? settingLines(group, input) : headlessLines(group)
    return [headline(group), ...under.map((line) => `  ${line}`)]
  }
  // one line for a kind with no run; for the headless runs, one for both of their groups
  const entries = (names: Group['name'][], kind: string): string[] => {
    const found = analysis.groups.filter((group) => names.includes(group.name))
    return found.length === 0 ? [`- ${kind}: no run in the window.`] : found.flatMap(entry)
  }
  return [
    ...unread,
    ...entries(['main'], KINDS.main),
    ...entries(['headless-5m', 'headless-1h'], 'Headless runs'),
    ...entries(['helpers'], KINDS.helpers),
  ]
}

export function reportText(input: Report): string {
  const { days, since, until, logs, unread, neverWrote, analysis } = input
  const date = (at: number) => new Date(at).toISOString().slice(0, 10)
  const never = `${things(neverWrote, 'run never wrote to the cache and is', 'runs never wrote to the cache and are')} in no row.`
  return [
    `# Prompt cache lifetime: the last ${things(days, 'day', 'days')}`,
    '',
    `From ${date(since)} to ${date(until)} (UTC), ${things(logs, 'session log', 'session logs')}. ` +
      'The costs are those of the cache alone, its writes and its reads, in weighted tokens (1 is one uncached input token).',
    '',
    ...(analysis.groups.length === 0
      ? [`There is no run in the window that wrote to the cache. ${never}`]
      : [
          ...table(analysis.groups),
          '',
          `A wait is 5 minutes or more between two requests of one run. It is lost when the cache was gone after it. ${never}`,
        ]),
    '',
    '## Recommendations',
    '',
    ...recommendations(input),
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

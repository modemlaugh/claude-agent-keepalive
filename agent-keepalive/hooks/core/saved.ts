// the words and the answer of `/agent-keepalive saved`: pure. no `$`, no
// clock, no I/O. it reads the plugin's own log lines, as the wiring hands them
// over, and adds up what they measured. docs/design.md, "What the pings
// saved", is the specification, and "The interface of `saved`" there lists the
// exports.
import { COMMANDS } from './optimize'
import { DEFAULT_CONFIG, readPrice } from './index'
import type { Kept } from './index'

/** a log file keeps its last lines, this many */
export const LOG_LINES = 5000
/** how far back the second part looks */
export const SAVED_WINDOW_MS = 30 * 86_400_000

export const SAVED_TEXTS = {
  HELP:
    'Nothing was changed. The form of this command:\n' +
    '/agent-keepalive saved: shows what the pings saved and what they cost',
  NO_LOG: 'The plugin keeps no log here, so what the pings saved is not known.',
  NOT_READ: 'The plugin could not read its log, so what the pings saved is not known. Try again.',
  GAP: 'Some of the log is missing or cannot be read, so these numbers are not complete.',
  PRICES: 'Counted as input tokens at API prices.',
}

/** null when it is not this command; 'help' for any word after `saved` */
export function savedFormOf(command: string, args: string): 'saved' | 'help' | null {
  if (!COMMANDS.includes(command)) return null
  const words = args.trim().split(/\s+/)
  if (words[0] !== 'saved') return null
  return words.length === 1 ? 'saved' : 'help'
}

/** the log files of one window: the text of each that was read, and how many could not be */
export type Logs = { texts: readonly string[]; unread: number }

// ---------------------------------------------------------------------------
// the lines

type Ping = { at: number; cost?: number; read: number }
type Wait = { at: number; gen: number; model?: string; nextAt?: number; pings: number; prefix: number; write: number; input: number; kept: Kept }
type Read = { pings: Map<string, Ping[]>; waits: Map<string, Wait>; isGap: boolean }

const KEPT: readonly unknown[] = ['whole', 'part', 'lost', 'none', 'unknown']

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const record = value as Record<string, unknown>
    return record.v === 1 && isNumber(record.at) && typeof record.event === 'string' ? record : undefined
  } catch {
    return undefined
  }
}

/** one line into the books. false for a line that does not hold what its event must */
function take(read: Read, line: Record<string, unknown>): boolean {
  if (line.event !== 'ping' && line.event !== 'return') return true
  const { helper, gen, cost, kept, pings, nextAt, model } = line
  if (typeof helper !== 'string' || !isNumber(gen)) return false
  const key = `${helper}@${gen}`
  const at = line.at as number
  if (line.event === 'ping') {
    // a ping that did not run has no cost
    if (cost !== undefined && !(isNumber(cost) && cost >= 0 && isNumber(line.read))) return false
    const list = read.pings.get(key) ?? []
    list.push({ at, cost: cost as number | undefined, read: line.read as number })
    read.pings.set(key, list)
    return true
  }
  if (!KEPT.includes(kept) || !isNumber(pings) || pings < 1) return false
  const isMeasured = kept === 'whole' || kept === 'part' || kept === 'lost'
  if (isMeasured && ![line.prefix, line.write, line.input].every(isNumber)) return false
  const wait: Wait = {
    at,
    gen,
    model: typeof model === 'string' ? model : undefined,
    nextAt: isNumber(nextAt) ? nextAt : undefined,
    pings,
    prefix: line.prefix as number,
    write: line.write as number,
    input: line.input as number,
    kept: kept as Kept,
  }
  // a wait with two lines counts once: the one that measured it
  const before = read.waits.get(key)
  if (before === undefined || before.kept === 'unknown') read.waits.set(key, wait)
  return true
}

function readLogs({ texts, unread }: Logs): Read {
  const read: Read = { pings: new Map(), waits: new Map(), isGap: unread > 0 }
  for (const text of texts) {
    const lines = text.split('\n').filter(line => line.trim() !== '')
    // a full file has lost its older lines
    if (lines.length >= LOG_LINES) read.isGap = true
    for (const line of lines) {
      const record = parsed(line)
      if (record === undefined || !take(read, record)) read.isGap = true
    }
  }
  return read
}

// ---------------------------------------------------------------------------
// the sums

type Sum = {
  /** the waits with a `return` line, and of them those that could not be measured */
  waits: number
  unknown: number
  /** the measured waits that outlasted the cache lifetime, and of them those whose cache was kept */
  long: number
  kept: number
  saved: number
  cost: number
  /** whether a ping is there whose wait has no `return` line */
  isUnmatched: boolean
  /** the day of the first `return` line, when an uncounted ping is from an earlier day */
  since?: string
}

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** the sums of the waits whose `return` line is not older than `from` */
function sumOf({ pings, waits }: Read, from: number): Sum {
  const sum: Sum = { waits: 0, unknown: 0, long: 0, kept: 0, saved: 0, cost: 0, isUnmatched: false }
  for (const [key, wait] of waits) {
    if (wait.at < from) continue
    const ran = (pings.get(key) ?? []).filter(one => one.cost !== undefined).sort((a, b) => a.at - b.at)
    // without the lines of its pings the cost is not known, so neither side counts
    if (ran.length < wait.pings) continue
    sum.waits++
    for (const one of ran) sum.cost += one.cost!
    if (wait.kept === 'unknown') sum.unknown++
    // within the cache lifetime the cache was there without the pings
    else if (wait.nextAt !== undefined && wait.nextAt >= wait.gen + DEFAULT_CONFIG.ttlMs) {
      sum.long++
      if (wait.kept !== 'whole' && wait.kept !== 'part') continue
      sum.kept++
      const kept = Math.min(wait.prefix, Math.max(0, wait.prefix - wait.write - wait.input))
      // a part is what a ping read, and no more
      const saved = wait.kept === 'part' ? Math.min(kept, ran.at(-1)!.read) : kept
      sum.saved += (1.25 - readPrice(wait.model)) * saved
    }
  }
  // the first `return` line of all: no spread, since a long history has more lines than a call takes arguments
  const first = [...waits.values()].reduce((least, one) => Math.min(least, one.at), Infinity)
  const uncounted = [...pings].filter(([key]) => !waits.has(key)).flatMap(([, list]) => list).filter(one => one.at >= from)
  sum.isUnmatched = uncounted.length > 0
  // by the day: a wait that is still on can have pinged before another one ended
  if (waits.size > 0 && uncounted.some(one => dayOf(one.at) < dayOf(first))) sum.since = dayOf(first)
  return sum
}

// ---------------------------------------------------------------------------
// the words

const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',')

/** a count of tokens to two figures */
function about(n: number): string {
  const rounded = Number(n.toPrecision(2))
  if (rounded >= 1e6) return `${Number((rounded / 1e6).toPrecision(2))} million`
  return grouped(Math.round(rounded))
}

const waitsText = (n: number): string => `${grouped(n)} ${n === 1 ? 'wait' : 'waits'}`

/** one part of the answer, and whether it names a number of tokens */
function part(heading: string, logs: Logs, from: number): { text: string; hasTokens: boolean } {
  const none = (text: string) => ({ text: `${heading}:\n${text}`, hasTokens: false })
  if (logs.texts.length === 0) {
    return none(logs.unread > 0 ? 'The log could not be read, so what the pings saved is not known.' : 'There is no log, so there is nothing to count.')
  }
  const read = readLogs(logs)
  const sum = sumOf(read, from)
  const gap = read.isGap ? [SAVED_TEXTS.GAP] : []
  if (sum.waits === 0) {
    const nothing = read.isGap ? 'No pings in what could be read.' : 'No pings yet.'
    const unmeasured = 'Pings were sent, and no wait that had one is measured yet. What they saved is not known.'
    return none([sum.isUnmatched ? unmeasured : nothing, ...gap].join('\n'))
  }
  const measured = sum.waits - sum.unknown
  const kept =
    measured === 0
      ? `${waitsText(sum.waits)} with a ping could not be measured.`
      : sum.long === 0
        ? 'No wait longer than 5 minutes has been measured.'
        : `The pings kept the cache for ${grouped(sum.kept)} of ${waitsText(sum.long)} longer than 5 minutes.`
  const saved = measured === 0 ? 'not known' : sum.saved < 0.5 ? 'nothing' : `about ${about(sum.saved)} tokens`
  const more = measured > 0 && sum.cost > sum.saved ? ', which is more than they saved' : ''
  const lines = [`${heading}:`, kept, `Saved: ${saved}. The pings cost about ${about(sum.cost)}${more}.`]
  if (measured > 0 && sum.unknown > 0) {
    lines.push(`${waitsText(sum.unknown)} could not be measured: ${sum.unknown === 1 ? 'its' : 'their'} pings count as cost only.`)
  }
  if (sum.since !== undefined) {
    lines.push(`Waits are measured since ${sum.since} (UTC): earlier pings are not counted.`)
  }
  return { text: [...lines, ...gap].join('\n'), hasTokens: true }
}

/** the answer: this session from its own log, then the last 30 days from every log */
export function savedText({ session, month, now }: { session: Logs; month: Logs; now: number }): string {
  const parts = [part('This session', session, -Infinity), part('Last 30 days on this computer', month, now - SAVED_WINDOW_MS)]
  const tail = parts.some(one => one.hasTokens) ? [SAVED_TEXTS.PRICES] : []
  return [...parts.map(one => one.text), ...tail].join('\n\n')
}

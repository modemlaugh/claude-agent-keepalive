// the words and the answer of `/agent-keepalive metrics`: pure. no `$`, no
// clock, no I/O. it reads the plugin's own log lines, as the wiring hands them
// over, and adds up what they measured. docs/design.md, "What the pings
// saved", is the specification, and "The interface of `metrics`" there lists the
// exports.
import { COMMANDS } from './optimize'
import { DEFAULT_CONFIG, readPrice } from './index'
import type { Kept } from './index'

/** a log file keeps its last lines, this many */
export const LOG_LINES = 5000
/** how far back the second part looks */
export const METRICS_WINDOW_MS = 30 * 86_400_000

export const METRICS_TEXTS = {
  HELP:
    'Nothing was changed. The form of this command:\n' +
    '/agent-keepalive metrics: shows what the pings saved and what they cost',
  NO_LOG: 'The plugin keeps no log here, so what the pings saved is not known.',
  NOT_READ: 'The plugin could not read its log, so what the pings saved is not known. Try again.',
  GAP: 'Some of the log is missing or cannot be read, so these numbers are not complete.',
  PRICES: 'Counted as input tokens at API prices.',
}

/** null when it is not this command; 'help' for any word after `metrics` */
export function metricsFormOf(command: string, args: string): 'metrics' | 'help' | null {
  if (!COMMANDS.includes(command)) return null
  const words = args.trim().split(/\s+/)
  if (words[0] !== 'metrics') return null
  return words.length === 1 ? 'metrics' : 'help'
}

/** the log files of one window: the text of each that was read, and how many could not be */
export type Logs = { texts: readonly string[]; unread: number }

// ---------------------------------------------------------------------------
// the lines

/** a wait with a `return` line */
type Wait = { at: number; gen: number; model?: string; nextAt?: number; spent: number; kept: Kept; keptTokens: number }
type Read = {
  /** the pings that ran, each with its wait's key: only the words need them */
  pings: { at: number; key: string }[]
  waits: Map<string, Wait>
  isGap: boolean
}

const KEPT: readonly unknown[] = ['whole', 'part', 'lost', 'none', 'unknown']

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isCount = (value: unknown): value is number => isNumber(value) && value >= 0
/** a time that a Date can hold: others have no day */
const isTime = (value: unknown): value is number => isNumber(value) && !Number.isNaN(new Date(value).getTime())
const isMeasured = (wait: Wait): boolean => wait.kept !== 'unknown'
const isKept = (kept: unknown): boolean => kept === 'whole' || kept === 'part'

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const record = value as Record<string, unknown>
    return record.v === 1 && isTime(record.at) && typeof record.event === 'string' ? record : undefined
  } catch {
    return undefined
  }
}

/** one line into the books. false for a line that does not hold what its event must */
function take(read: Read, line: Record<string, unknown>): boolean {
  if (line.event !== 'ping' && line.event !== 'return') return true
  const { helper, gen, cost, spent, kept, keptTokens, pings, nextAt, model } = line
  if (typeof helper !== 'string' || !isNumber(gen)) return false
  const key = `${helper}@${gen}`
  const at = line.at as number
  if (line.event === 'ping') {
    // a ping that did not run has no cost
    if (cost === undefined) return true
    if (!isCount(cost)) return false
    read.pings.push({ at, key })
    return true
  }
  if (!KEPT.includes(kept) || !isNumber(pings) || pings < 1 || !isCount(spent)) return false
  if (isKept(kept) && !isCount(keptTokens)) return false
  const wait: Wait = {
    at,
    gen,
    model: typeof model === 'string' ? model : undefined,
    nextAt: isNumber(nextAt) ? nextAt : undefined,
    spent,
    kept: kept as Kept,
    keptTokens: isKept(kept) ? (keptTokens as number) : 0,
  }
  // each line of a wait has pings of its own, so they cost what both say. the one that has the return says the rest
  const before = read.waits.get(key)
  const said = before !== undefined && before.nextAt !== undefined && isMeasured(before) ? before : wait
  read.waits.set(key, { ...said, spent: spent + (before?.spent ?? 0) })
  return true
}

function readLogs({ texts, unread }: Logs): Read {
  const read: Read = { pings: [], waits: new Map(), isGap: unread > 0 }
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
  /** whether a ping ran whose wait has no `return` line */
  isUnmatched: boolean
  /** the day of the first measured wait, when such a ping is from an earlier day */
  firstDay?: string
}

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** the sums of the waits whose `return` line is not older than `from` */
function sumOf({ pings, waits }: Read, from: number): Sum {
  const sum: Sum = { waits: 0, unknown: 0, long: 0, kept: 0, saved: 0, cost: 0, isUnmatched: false }
  for (const wait of waits.values()) {
    if (wait.at < from) continue
    sum.waits++
    sum.cost += wait.spent
    if (!isMeasured(wait)) sum.unknown++
    // within the cache lifetime the cache was there without the pings
    else if (wait.nextAt !== undefined && wait.nextAt >= wait.gen + DEFAULT_CONFIG.ttlMs) {
      sum.long++
      if (isKept(wait.kept)) sum.kept++
      sum.saved += (1.25 - readPrice(wait.model)) * wait.keptTokens
    }
  }
  const uncounted = pings.filter(one => one.at >= from && !waits.has(one.key))
  sum.isUnmatched = uncounted.length > 0
  // no spread: a long history has more lines than a call takes arguments
  const first = [...waits.values()].filter(isMeasured).reduce((least, one) => Math.min(least, one.at), Infinity)
  if (first < Infinity && uncounted.some(one => dayOf(one.at) < dayOf(first))) sum.firstDay = dayOf(first)
  return sum
}

// ---------------------------------------------------------------------------
// the words

const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',')

/** a count of tokens to two figures */
function about(n: number): string {
  const rounded = Number(n.toPrecision(2))
  if (rounded >= 1e9) return `${Number((rounded / 1e9).toPrecision(2))} billion`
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
  const gap = read.isGap ? [METRICS_TEXTS.GAP] : []
  if (sum.waits === 0) {
    const nothing = read.isGap ? 'No ping that ran is in what could be read.' : 'No ping has run yet.'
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
  if (sum.firstDay !== undefined) lines.push(`The first measured wait is from ${sum.firstDay} (UTC).`)
  return { text: [...lines, ...gap].join('\n'), hasTokens: true }
}

/** the answer: this session from its own log, then the last 30 days from every log */
export function metricsText({ session, month, now }: { session: Logs; month: Logs; now: number }): string {
  const parts = [part('This session', session, -Infinity), part('Last 30 days on this computer', month, now - METRICS_WINDOW_MS)]
  const tail = parts.some(one => one.hasTokens) ? [METRICS_TEXTS.PRICES] : []
  return [...parts.map(one => one.text), ...tail].join('\n\n')
}

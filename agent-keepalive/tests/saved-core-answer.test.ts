// the answer of `/agent-keepalive saved`: the reading of the plugin's log
// lines, the sums and the words. docs/design.md, "What the pings saved". the
// log lines are made up.
import { describe, expect, test } from 'claude-code/testing'
import { SAVED_TEXTS, savedFormOf, savedText } from '../hooks/core/saved'
import type { Logs } from '../hooks/core/saved'

const DAY = 86_400_000
/** 2026-12-24T12:00:00Z */
const NOW = Date.UTC(2026, 11, 24, 12)
const G = NOW - 3_600_000

type More = Record<string, unknown>
const common = (event: string, helper: string, gen: number, more: More) => ({ v: 1, at: gen + 400_000, event, session: 's', helper, gen, model: 'claude-opus-5-5', ttl: '5m', ...more })
/** a ping that ran */
const ping = (helper: string, cost = 2_000, read = 40_000, more: More = {}, gen = G) =>
  common('ping', helper, gen, { at: gen + 280_000, cost, read, write: 0, input: 88, prefix: read + 88, outcome: 'reused', ...more })
/** a `return` line: by default a long wait whose cache was kept whole, K = 39,801 */
const back = (helper: string, kept = 'whole', more: More = {}, gen = G) => {
  const counts = kept === 'none' || kept === 'unknown' ? {} : { read: 39_855, write: 197, input: 2 }
  const nextAt = kept === 'none' ? {} : { nextAt: gen + 330_000 }
  return common('return', helper, gen, { pings: 1, spent: 2_000, prefix: 40_000, ...counts, ...nextAt, kept, ...more })
}
const wait = (helper: string, kept = 'whole', more: More = {}, cost = 2_000, gen = G) => [ping(helper, cost, 40_000, {}, gen), back(helper, kept, more, gen)]

const file = (...lines: unknown[]) => lines.map(one => (typeof one === 'string' ? one : JSON.stringify(one))).join('\n') + '\n'
const logs = (...lines: unknown[]): Logs => ({ texts: lines.length > 0 ? [file(...lines)] : [], unread: 0 })
const NONE: Logs = { texts: [], unread: 0 }

/** the two parts, each by its lines, for the same lines in both */
const answer = (session: Logs, month: Logs = session) => savedText({ session, month, now: NOW })
const sessionPart = (session: Logs) => answer(session).split('\n\n')[0]
const monthPart = (month: Logs) => answer(NONE, month).split('\n\n')[1]

const PRICES = 'Counted as input tokens at API prices.'
const GAP = 'Some of the log is missing or cannot be read, so these numbers are not complete.'

describe('the words typed', () => {
  test('`saved` alone, under either name', () => {
    expect(['agent-keepalive', 'agent-keepalive:agent-keepalive'].map(name => savedFormOf(name, ' saved '))).toEqual(['saved', 'saved'])
  })

  test('any word after `saved` gets the form', () => {
    expect(['saved 30', 'saved help', 'saved saved'].map(args => savedFormOf('agent-keepalive', args))).toEqual(['help', 'help', 'help'])
    expect(SAVED_TEXTS.HELP).toBe('Nothing was changed. The form of this command:\n/agent-keepalive saved: shows what the pings saved and what they cost')
  })

  test('other words and other commands are not this one', () => {
    expect(['', 'Saved', 'savedx', 'off', 'optimize saved'].map(args => savedFormOf('agent-keepalive', args))).toEqual([null, null, null, null, null])
    expect(savedFormOf('compact', 'saved')).toBeNull()
  })
})

describe('the sums', () => {
  test('two parts: this session and the last 30 days on this computer', () => {
    const lines = logs(...wait('a'), ...wait('b'), ...wait('c', 'lost'))
    // 2 kept waits of 1.2 * 39801 = 95522; 3 pings of 2000
    expect(answer(lines)).toBe(
      'This session:\nThe pings kept the cache for 2 of 3 waits longer than 5 minutes.\n' +
        'Saved: about 96,000 tokens. The pings cost about 6,000.\n\n' +
        'Last 30 days on this computer:\nThe pings kept the cache for 2 of 3 waits longer than 5 minutes.\n' +
        'Saved: about 96,000 tokens. The pings cost about 6,000.\n\n' +
        PRICES,
    )
  })

  test('a wait that ended within the cache lifetime saved nothing, and its pings are cost', () => {
    const lines = logs(...wait('a', 'whole', { nextAt: G + 299_999 }), ...wait('b', 'whole', { nextAt: G + 300_000 }))
    expect(sessionPart(lines)).toBe(
      'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' + 'Saved: about 48,000 tokens. The pings cost about 4,000.',
    )
  })

  test('the price of a read is that of the helper’s model', () => {
    // 1.15 * 39801 = 45771
    expect(sessionPart(logs(...wait('a', 'whole', { model: 'claude-haiku-4-5' })))).toContain('Saved: about 46,000 tokens.')
  })

  test('a wait kept in part saves no more than the last ping that ran read', () => {
    // K = 40000 - 199 = 39801, the last ping read 20000: 1.2 * 20000
    const lines = logs(ping('a', 2_000, 39_000), ping('a', 1_000, 20_000, { at: G + 290_000 }), back('a', 'part', { pings: 2 }))
    expect(sessionPart(lines)).toContain('Saved: about 24,000 tokens. The pings cost about 3,000.')
  })

  test('what is kept is never more than the prefix, and never below nothing', () => {
    expect(sessionPart(logs(...wait('a', 'whole', { write: -500_000 })))).toContain('Saved: about 48,000 tokens.')
    expect(sessionPart(logs(...wait('a', 'whole', { write: 500_000 })))).toContain('Saved: nothing.')
  })

  test('every ping of a wait with a `return` line is cost: a late one too, a failed one not', () => {
    const failed = common('ping', 'a', G, { outcome: 'failed', reason: 'deadline' })
    const lines = logs(ping('a', 2_000), ping('a', 3_000, 40_000, { superseded: true }), failed, back('a'))
    expect(sessionPart(lines)).toContain('The pings cost about 5,000.')
  })

  test('the pings of a helper that never came back are cost', () => {
    expect(sessionPart(logs(...wait('a'), ...wait('b', 'none', {}, 7_000)))).toBe(
      'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' + 'Saved: about 48,000 tokens. The pings cost about 9,000.',
    )
  })

  test('large numbers, to two figures', () => {
    const many = Array.from({ length: 9 }, (_, i) => wait(`h${i}`, i === 8 ? 'lost' : 'whole', { prefix: 240_000 }, 21_000)).flat()
    // 8 * 1.2 * 239801 = 2302090; 9 * 21000
    expect(sessionPart(logs(...many))).toBe(
      'This session:\nThe pings kept the cache for 8 of 9 waits longer than 5 minutes.\n' + 'Saved: about 2.3 million tokens. The pings cost about 190,000.',
    )
  })

  test('a million that rounding makes reads as a million, and a small number stays itself', () => {
    expect(sessionPart(logs(...wait('a', 'whole', { prefix: 833_100 }, 96)))).toContain('Saved: about 1 million tokens. The pings cost about 96.')
  })

  test('the words say plainly when the pings cost more than they saved', () => {
    expect(sessionPart(logs(...wait('a', 'whole', {}, 90_000)))).toContain(
      'Saved: about 48,000 tokens. The pings cost about 90,000, which is more than they saved.',
    )
    expect(sessionPart(logs(...wait('a', 'lost')))).toBe(
      'This session:\nThe pings kept the cache for 0 of 1 wait longer than 5 minutes.\n' +
        'Saved: nothing. The pings cost about 2,000, which is more than they saved.',
    )
  })

  test('with no long wait measured, nothing is saved', () => {
    expect(sessionPart(logs(...wait('a', 'whole', { nextAt: G + 100_000 })))).toBe(
      'This session:\nNo wait longer than 5 minutes has been measured.\n' +
        'Saved: nothing. The pings cost about 2,000, which is more than they saved.',
    )
  })

  test('a wait that could not be measured is never counted as saved', () => {
    expect(sessionPart(logs(...wait('a'), ...wait('b', 'unknown')))).toBe(
      'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' +
        'Saved: about 48,000 tokens. The pings cost about 4,000.\n' +
        '1 wait could not be measured: its pings count as cost only.',
    )
    expect(sessionPart(logs(...wait('a', 'unknown'), ...wait('b', 'unknown')))).toBe(
      'This session:\n2 waits with a ping could not be measured.\n' + 'Saved: not known. The pings cost about 4,000.',
    )
  })

  test('a `return` line that is there twice counts once', () => {
    const lines = logs(...wait('a'), back('a', 'unknown'))
    expect(sessionPart(lines)).toContain('Saved: about 48,000 tokens. The pings cost about 2,000.')
    expect(sessionPart(lines)).not.toContain('could not be measured')
  })
})

describe('the two windows', () => {
  test('a wait that began in another session’s file is counted in the 30 days, and not in the session', () => {
    const before = file(ping('a'))
    const after = file(back('a'))
    expect(sessionPart({ texts: [after], unread: 0 })).toBe('This session:\nNo pings yet.')
    expect(monthPart({ texts: [before, after], unread: 0 })).toContain('for 1 of 1 wait longer than 5 minutes.')
  })

  test('the 30 days go by the time of the `return` line', () => {
    const old = NOW - 30 * DAY - 400_001
    const edge = NOW - 30 * DAY - 400_000
    const lines = logs(...wait('a', 'whole', {}, 2_000, old), ...wait('b', 'lost', {}, 3_000, edge))
    expect(monthPart(lines)).toContain('for 0 of 1 wait longer than 5 minutes.')
    expect(monthPart(lines)).toContain('The pings cost about 3,000')
    // the session is not cut by time
    expect(sessionPart(lines)).toContain('for 1 of 2 waits')
  })
})

describe('what is not known', () => {
  test('no log', () => {
    expect(answer(NONE)).toBe('This session:\nThere is no log, so there is nothing to count.\n\nLast 30 days on this computer:\nThere is no log, so there is nothing to count.')
  })

  test('a log with no ping', () => {
    const lines = logs({ v: 1, at: NOW, event: 'calibrate', session: 's' })
    expect(answer(lines)).toBe('This session:\nNo pings yet.\n\nLast 30 days on this computer:\nNo pings yet.')
  })

  test('pings, and no wait measured yet', () => {
    expect(answer(logs(ping('a')))).toBe(
      'This session:\nPings were sent, and no wait that had one is measured yet. What they saved is not known.\n\n' +
        'Last 30 days on this computer:\nPings were sent, and no wait that had one is measured yet. What they saved is not known.',
    )
  })

  test('pings of an older version count as no cost, and the answer says from which day it measures', () => {
    const older = ping('old', 1_000_000, 40_000, {}, G - 3 * DAY)
    expect(sessionPart(logs(older, ...wait('a')))).toBe(
      'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' +
        'Saved: about 48,000 tokens. The pings cost about 2,000.\n' +
        'Waits are measured since 2026-12-24 (UTC): earlier pings are not counted.',
    )
  })

  test('no day is named when no ping came before the first `return` line', () => {
    expect(sessionPart(logs(...wait('a'), ping('waiting-now', 5_000, 40_000, { at: G + 500_000 })))).not.toContain('since')
  })

  test('a ping of the same day whose wait is still on says nothing about the measuring', () => {
    const other = ping('still-waiting', 5_000, 40_000, { at: G })
    expect(sessionPart(logs(other, ...wait('a')))).not.toContain('since')
  })

  test('a log that cannot be read', () => {
    expect(answer({ texts: [], unread: 1 })).toBe(
      'This session:\nThe log could not be read, so what the pings saved is not known.\n\n' +
        'Last 30 days on this computer:\nThe log could not be read, so what the pings saved is not known.',
    )
  })

  test('one of several files cannot be read', () => {
    expect(monthPart({ texts: [file(...wait('a'))], unread: 1 })).toContain(`The pings cost about 2,000.\n${GAP}`)
  })

  test('lines that do not parse, or lack what they must hold, are gaps', () => {
    for (const line of ['{"v":1,', '[1]', 'null', { ...back('b'), kept: 'maybe' }, { ...back('b'), pings: 'x' }, { ...ping('b'), cost: -1 }, { ...back('b'), write: undefined }, { v: 2, at: 1, event: 'ping' }]) {
      expect(sessionPart(logs(...wait('a'), line)), JSON.stringify(line)).toContain(`The pings cost about 2,000.\n${GAP}`)
    }
    expect(sessionPart(logs('not a line'))).toBe(`This session:\nNo pings in what could be read.\n${GAP}`)
  })

  test('other lines are no gap', () => {
    const lines = logs(common('stop', 'a', G, { reason: 'cold' }), { v: 1, at: NOW, event: 'calibrate', session: 's' }, ...wait('a'), '')
    expect(sessionPart(lines)).not.toContain(GAP)
  })

  test('a file at its 5,000 lines has lost older ones', () => {
    const stop = JSON.stringify(common('stop', 'a', G, { reason: 'cold' }))
    const filler = Array.from({ length: 4_998 }, () => stop)
    expect(sessionPart(logs(...wait('a'), ...filler))).toContain(GAP)
    expect(sessionPart(logs(...wait('a'), ...filler.slice(1)))).not.toContain(GAP)
  })

  test('a number is shown only with what it is counted in', () => {
    expect(answer(logs(ping('a')))).not.toContain(PRICES)
    expect(answer(logs(...wait('a')))).toContain(PRICES)
  })
})

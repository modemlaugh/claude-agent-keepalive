// the answer of `/agent-keepalive metrics`: the reading of the plugin's log
// lines, the sums and the words. docs/design.md, "What the pings saved". the
// log lines are made up.
import { describe, expect, test } from 'claude-code/testing'
import { METRICS_TEXTS, metricsFormOf, metricsText } from '../hooks/core/metrics'
import type { Logs } from '../hooks/core/metrics'

const DAY = 86_400_000
/** 2026-12-24T12:00:00Z */
const NOW = Date.UTC(2026, 11, 24, 12)
const G = NOW - 3_600_000

type More = Record<string, unknown>
const common = (event: string, helper: string, gen: number, more: More) => ({ v: 1, at: gen + 400_000, event, session: 's', helper, gen, model: 'claude-opus-5-5', ttl: '5m', ...more })
/** a ping that ran */
const ping = (helper: string, cost = 2_000, read = 40_000, more: More = {}, gen = G) =>
  common('ping', helper, gen, { at: gen + 280_000, cost, read, write: 0, input: 88, prefix: read + 88, outcome: 'reused', ...more })
/** a `return` line: by default a long wait whose cache was kept whole, 39,801 tokens of it */
const back = (helper: string, kept = 'whole', more: More = {}, gen = G) => {
  const counts = kept === 'none' || kept === 'unknown' ? {} : { read: 39_855, write: 197, input: 2 }
  const tokens = kept === 'whole' || kept === 'part' ? { keptTokens: 39_801 } : {}
  const nextAt = kept === 'none' ? {} : { nextAt: gen + 330_000 }
  return common('return', helper, gen, { pings: 1, spent: 2_000, prefix: 40_000, ...counts, ...tokens, ...nextAt, kept, ...more })
}
const wait = (helper: string, kept = 'whole', more: More = {}, cost = 2_000, gen = G) => [ping(helper, cost, 40_000, {}, gen), back(helper, kept, { spent: cost, ...more }, gen)]

const file = (...lines: unknown[]) => lines.map(one => (typeof one === 'string' ? one : JSON.stringify(one))).join('\n') + '\n'
const logs = (...lines: unknown[]): Logs => ({ texts: lines.length > 0 ? [file(...lines)] : [], unread: 0 })
const NONE: Logs = { texts: [], unread: 0 }

/** the two parts, each by its lines, for the same lines in both */
const answer = (session: Logs, month: Logs = session) => metricsText({ session, month, now: NOW })
const sessionPart = (session: Logs) => answer(session).split('\n\n')[0]
const monthPart = (month: Logs) => answer(NONE, month).split('\n\n')[1]

const PRICES = 'Counted as input tokens at API prices.'
const GAP = 'Some of the log is missing or cannot be read, so these numbers are not complete.'

describe('the words typed', () => {
  test('`metrics` alone, under either name', () => {
    expect(['agent-keepalive', 'agent-keepalive:agent-keepalive'].map(name => metricsFormOf(name, ' metrics '))).toEqual(['metrics', 'metrics'])
  })

  test('any word after `metrics` gets the form', () => {
    expect(['metrics 30', 'metrics help', 'metrics metrics'].map(args => metricsFormOf('agent-keepalive', args))).toEqual(['help', 'help', 'help'])
    expect(METRICS_TEXTS.HELP).toBe('Nothing was changed. The form of this command:\n/agent-keepalive metrics: shows what the pings saved and what they cost')
  })

  test('other words and other commands are not this one', () => {
    expect(['', 'Metrics', 'metricsx', 'saved', 'off', 'optimize metrics'].map(args => metricsFormOf('agent-keepalive', args))).toEqual([null, null, null, null, null, null])
    expect(metricsFormOf('compact', 'metrics')).toBeNull()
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

  test('the saving goes by the tokens that the line says were kept', () => {
    // 1.2 * 20000, whatever the growth and the prefix are
    expect(sessionPart(logs(...wait('a', 'part', { keptTokens: 20_000 }, 3_000)))).toContain('Saved: about 24,000 tokens. The pings cost about 3,000.')
    expect(sessionPart(logs(...wait('a', 'whole', { keptTokens: 0 })))).toContain('Saved: nothing.')
  })

  test('the cost is that of the `return` line: no number needs a `ping` line', () => {
    const line = back('a', 'whole', { pings: 3, spent: 5_000 })
    const said = 'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\nSaved: about 48,000 tokens. The pings cost about 5,000.'
    expect(sessionPart(logs(line))).toBe(said)
    expect(sessionPart(logs(ping('a', 700), line, ping('a', 900, 40_000, { superseded: true })))).toBe(said)
  })

  test('the pings of a helper that never came back are cost', () => {
    expect(sessionPart(logs(...wait('a'), ...wait('b', 'none', {}, 7_000)))).toBe(
      'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' + 'Saved: about 48,000 tokens. The pings cost about 9,000.',
    )
  })

  test('large numbers, to two figures', () => {
    const many = Array.from({ length: 9 }, (_, i) => wait(`h${i}`, i === 8 ? 'lost' : 'whole', i === 8 ? {} : { keptTokens: 239_801 }, 21_000)).flat()
    // 8 * 1.2 * 239801 = 2302090; 9 * 21000
    expect(sessionPart(logs(...many))).toBe(
      'This session:\nThe pings kept the cache for 8 of 9 waits longer than 5 minutes.\n' + 'Saved: about 2.3 million tokens. The pings cost about 190,000.',
    )
  })

  test('a million that rounding makes reads as a million, and a small number stays itself', () => {
    expect(sessionPart(logs(...wait('a', 'whole', { keptTokens: 832_901 }, 96)))).toContain('Saved: about 1 million tokens. The pings cost about 96.')
  })

  test('a thousand million and more is said in billions', () => {
    const saved = (keptTokens: number) => sessionPart(logs(...wait('a', 'whole', { keptTokens })))
    // 1.2 times each
    expect(saved(820_000_000)).toContain('Saved: about 980 million tokens.')
    expect(saved(830_000_000)).toContain('Saved: about 1 billion tokens.')
    expect(saved(2_400_000_000)).toContain('Saved: about 2.9 billion tokens.')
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
    expect(sessionPart(logs(...wait('a'), ...wait('b', 'unknown'), ...wait('c', 'unknown')))).toContain(
      '\n2 waits could not be measured: their pings count as cost only.',
    )
  })

  test('a wait with two lines counts once, by the one that measured it, and costs what both say', () => {
    const measured = back('a', 'whole', { spent: 3_000 })
    for (const other of ['none', 'unknown']) {
      const first = back('a', other, { spent: 1_000, at: G + 300_000 })
      for (const lines of [logs(first, measured), logs(measured, first)]) {
        expect(sessionPart(lines)).toBe(
          'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\nSaved: about 48,000 tokens. The pings cost about 4,000.',
        )
      }
    }
    expect(sessionPart(logs(back('a', 'unknown'), back('a', 'none')))).toContain('The pings cost about 4,000')
  })
})

describe('the two windows', () => {
  test('a wait that began in another session’s file is counted where its `return` line is', () => {
    const before = file(ping('a'))
    const after = file(back('a'))
    expect(sessionPart({ texts: [after], unread: 0 })).toContain('for 1 of 1 wait longer than 5 minutes.\nSaved: about 48,000 tokens. The pings cost about 2,000.')
    expect(sessionPart({ texts: [before], unread: 0 })).toContain('Pings were sent, and no wait that had one is measured yet.')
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

  test('a new session: it has no log, and the numbers of the 30 days still say what they count', () => {
    expect(answer(NONE, logs(...wait('a')))).toBe(
      'This session:\nThere is no log, so there is nothing to count.\n\n' +
        'Last 30 days on this computer:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' +
        'Saved: about 48,000 tokens. The pings cost about 2,000.\n\n' +
        PRICES,
    )
  })

  test('a log with no ping', () => {
    const lines = logs({ v: 1, at: NOW, event: 'calibrate', session: 's' })
    expect(answer(lines)).toBe('This session:\nNo ping has run yet.\n\nLast 30 days on this computer:\nNo ping has run yet.')
  })

  test('a log whose pings all failed: none ran', () => {
    const failed = common('ping', 'a', G, { outcome: 'failed', reason: 'api-error' })
    expect(sessionPart(logs(failed))).toBe('This session:\nNo ping has run yet.')
    expect(sessionPart(logs(failed, 'not a line'))).toBe(`This session:\nNo ping that ran is in what could be read.\n${GAP}`)
  })

  test('pings, and no wait measured yet', () => {
    expect(answer(logs(ping('a')))).toBe(
      'This session:\nPings were sent, and no wait that had one is measured yet. What they saved is not known.\n\n' +
        'Last 30 days on this computer:\nPings were sent, and no wait that had one is measured yet. What they saved is not known.',
    )
  })

  test('pings of an older version count as no cost, and the answer says when the first measured wait was', () => {
    const older = ping('old', 1_000_000, 40_000, {}, G - 3 * DAY)
    expect(sessionPart(logs(older, ...wait('a')))).toBe(
      'This session:\nThe pings kept the cache for 1 of 1 wait longer than 5 minutes.\n' +
        'Saved: about 48,000 tokens. The pings cost about 2,000.\n' +
        'The first measured wait is from 2026-12-24 (UTC).',
    )
  })

  test('no day is named when no ping came before the first `return` line', () => {
    expect(sessionPart(logs(...wait('a'), ping('waiting-now', 5_000, 40_000, { at: G + 500_000 })))).not.toContain('first measured')
  })

  test('a ping of the same day whose wait is still on says nothing about the measuring', () => {
    const other = ping('still-waiting', 5_000, 40_000, { at: G })
    expect(sessionPart(logs(other, ...wait('a')))).not.toContain('first measured')
  })

  test('nor does a wait that was pinged on one day and measured on the next', () => {
    expect(sessionPart(logs(ping('a', 2_000, 40_000, { at: G - DAY }), back('a')))).not.toContain('first measured')
  })

  test('a failed ping from an earlier day says nothing about the measuring', () => {
    const failed = common('ping', 'old', G - 3 * DAY, { outcome: 'failed', reason: 'api-error' })
    expect(sessionPart(logs(failed, ...wait('a')))).not.toContain('first measured')
  })

  test('a wait that could not be measured is not the first measured one', () => {
    const older = ping('old', 1_000, 40_000, {}, G - 5 * DAY)
    const unknown = wait('b', 'unknown', {}, 2_000, G - 3 * DAY)
    expect(sessionPart(logs(older, ...unknown, ...wait('a')))).toContain('The first measured wait is from 2026-12-24 (UTC).')
    expect(sessionPart(logs(older, ...unknown))).not.toContain('first measured')
  })

  test('a ping of 0.1.x whose counts were not known is a ping that ran, and no gap', () => {
    const old = common('ping', 'old', G, { outcome: 'unknown', cost: 0 })
    expect(sessionPart(logs(old))).toBe('This session:\nPings were sent, and no wait that had one is measured yet. What they saved is not known.')
    expect(sessionPart(logs(old, ...wait('a')))).not.toContain(GAP)
  })

  test('a line whose time no date can hold is a damaged line', () => {
    const older = ping('old', 1_000, 40_000, {}, G - 5 * DAY)
    for (const at of [8.64e15 + 1, -8.64e15 - 1, 1e300]) {
      expect(sessionPart(logs(older, back('b', 'whole', { at })))).toContain(GAP)
      expect(sessionPart(logs(...wait('a'), ping('b', 1, 1, { at })))).toContain(`The pings cost about 2,000.\n${GAP}`)
    }
    expect(sessionPart(logs(...wait('a', 'whole', { at: 8.64e15 })))).not.toContain(GAP)
  })

  test('the whole answer with no data folder, and when the folder or the clock cannot be read', () => {
    expect(METRICS_TEXTS.NO_LOG).toBe('The plugin keeps no log here, so what the pings saved is not known.')
    expect(METRICS_TEXTS.NOT_READ).toBe('The plugin could not read its log, so what the pings saved is not known. Try again.')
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
    for (const line of ['{"v":1,', '[1]', 'null', { ...back('b'), kept: 'maybe' }, { ...back('b'), pings: 'x' }, { ...back('b'), pings: 0 }, { ...ping('b'), cost: -1 }, { ...back('b'), keptTokens: undefined }, { ...back('b', 'part'), keptTokens: -1 }, { ...back('b'), spent: undefined }, { ...back('b', 'none'), spent: -1 }, { v: 2, at: 1, event: 'ping' }]) {
      expect(sessionPart(logs(...wait('a'), line)), JSON.stringify(line)).toContain(`The pings cost about 2,000.\n${GAP}`)
    }
    expect(sessionPart(logs('not a line'))).toBe(`This session:\nNo ping that ran is in what could be read.\n${GAP}`)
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

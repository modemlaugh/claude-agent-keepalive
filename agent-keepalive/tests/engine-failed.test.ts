// a ping that failed: docs/design.md, "A ping's life" (3. The result, 5. The
// deadline), "A ping's outcome" (failed: the back-off, no change to the base) and
// "The ping time" (during a back-off no ping launches). the first back-off is
// 30 s.
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import { NO_USAGE, REUSED, aborted, answer, apiError, at, callsOf, coreState, emptyReply, late, logLines, release, row, session } from './engine-harness'
import type { World } from './engine-harness'

const state = (w: World) => coreState(w) as CoreState
const calls = (w: World) => w.calls.map(one => [one.helperId, one.at])
const lines = (w: World) => logLines(w).filter(one => one.event !== 'calibrate')
const short = (one: LogRecord) => [one.event, one.reason ?? one.outcome, one.helper, one.at]

describe('a ping whose call the API answered with an error', () => {
  test('an api-error: no call during the 30 s back-off, and a call at its end', { timeoutMs: 20_000 }, async ($, on) => {
    // helper-b's ping time comes 10 s into the back-off, and its cache would be
    // cold at the back-off's end; helper-c's comes just as it ends.
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b', { at: 1_010_000 }), row('helper-c', { at: 1_030_000 })] })
    answer(w, 'helper-a', apiError())
    await at(w, 300_000)
    expect(calls(w)).toEqual([['helper-a', 1_270_000], ['helper-c', 1_300_000]])
    expect(lines(w).map(short)).toEqual([
      ['ping', 'api-error', 'helper-a', 1_270_000],
      ['skip', 'backoff', 'helper-a', 1_275_000],
      ['skip', 'backoff', 'helper-b', 1_280_000],
      ['stop', 'cold', 'helper-a', 1_290_000],
      ['stop', 'cold', 'helper-b', 1_300_000],
      ['ping', 'reused', 'helper-c', 1_300_000],
    ])
    expect(lines(w)[0]).toMatchObject({ outcome: 'failed', ping: 'helper-a@1270000' })
  })

  test('after the back-off, a due ping launches again', async ($, on) => {
    // helper-b's ping time comes just as the back-off ends, its window open.
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b', { at: 1_030_000 })] })
    answer(w, 'helper-a', apiError())
    await at(w, 274_999)
    expect(calls(w)).toEqual([['helper-a', 1_270_000]])
    await at(w, 305_000)
    expect(calls(w)).toEqual([['helper-a', 1_270_000], ['helper-b', 1_300_000]])
  })
})

describe('a ping whose call was cut short, or resolved in an unknown way', () => {
  for (const [reason, given, line] of [
    ['timeout', late(aborted(), 2_000), { at: 1_272_000, requestAt: 1_270_000, delayMs: 0 }],
    ['other', { value: { isAnswered: false, reason: 'refusal', usage: NO_USAGE } }, { at: 1_270_000 }],
  ] as const) {
    test(`a call that is aborted early logs timeout, and one that resolves in an unknown way logs other: ${reason}`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a')] })
      answer(w, 'helper-a', given)
      await at(w, 274_999)
      expect(lines(w)).toEqual([expect.objectContaining({ event: 'ping', outcome: 'failed', reason, ...line })])
      expect([state(w).backoffMs, state(w).helpers['helper-a']?.base]).toEqual([30_000, 1_000_000])
    })
  }
})

describe("a call that never settles (A ping's life, 5)", () => {
  test('three calls that never settle: deadline lines, their slots free, and a late result that changes and logs nothing', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b'), row('helper-c'), row('helper-d', { at: 1_085_000 })] })
    for (const id of ['helper-a', 'helper-b', 'helper-c']) answer(w, id, 'held')
    await at(w, 330_000)
    expect(lines(w).filter(one => one.event === 'ping').map(one => [one.at, one.ping, one.outcome, one.reason])).toEqual([
      [1_330_000, 'helper-a@1270000', 'failed', 'deadline'],
      [1_330_000, 'helper-b@1270000', 'failed', 'deadline'],
      [1_330_000, 'helper-c@1270000', 'failed', 'deadline'],
    ])
    expect(state(w).pings).toEqual({})
    // the deadlines' back-off ends at 1360000, in helper-d's window.
    await at(w, 360_000)
    expect(lines(w).filter(one => one.helper === 'helper-d').map(short)).toEqual([
      ['skip', 'backoff', 'helper-d', 1_355_000],
      ['ping', 'reused', 'helper-d', 1_360_000],
    ])
    expect(callsOf(w, 'helper-d').map(one => one.at)).toEqual([1_360_000])
    expect(w.tools).toEqual([])
    await at(w, 361_000)
    const before = { state: state(w), log: logLines(w), stores: w.storeSets.length }
    await release(w, 'helper-a', emptyReply(REUSED))
    expect({ state: state(w), log: logLines(w), stores: w.storeSets.length }).toEqual(before)
  })
})

// a ping that Claude Code refuses (the call throws): docs/design.md, "A ping's
// life" (4. Refused), "The ping time" (the helpers that were refused come last)
// and "Edge cases" ("Refused pings").
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState } from '../types'
import { answer, at, callsOf, coreState, emptyReply, logLines, row, session, statusLine, thrown } from './engine-harness'
import type { World } from './engine-harness'

const state = (w: World) => coreState(w) as CoreState
const calls = (w: World) => w.calls.map(one => [one.helperId, one.at])
const lines = (w: World) => logLines(w).filter(one => one.event !== 'calibrate')

describe('a refused ping', () => {
  test('a helper that is refused each time: a call at each tick, one refused line, then cold', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', thrown())
    await at(w, 300_000)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000, 1_275_000, 1_280_000, 1_285_000])
    expect(lines(w).map(one => [one.event, one.reason, one.at, one.spent])).toEqual([
      ['skip', 'refused', 1_270_000, undefined],
      ['stop', 'cold', 1_290_000, 0],
    ])
    expect([state(w).backoffMs, state(w).calibration.delays, state(w).calibration.unshared ?? []]).toEqual([0, [], []])
  })

  test('three refused helpers do not keep a fourth one from its ping', async ($, on) => {
    const w = await session($, on, { agents: ['helper-a', 'helper-b', 'helper-c', 'helper-z'].map(id => row(id)) })
    for (const id of ['helper-a', 'helper-b', 'helper-c']) answer(w, id, thrown())
    await at(w, 274_999)
    expect(calls(w)).toEqual([['helper-a', 1_270_000], ['helper-b', 1_270_000], ['helper-c', 1_270_000]])
    await at(w, 275_000)
    expect(calls(w).slice(3)).toEqual([['helper-z', 1_275_000], ['helper-a', 1_275_000], ['helper-b', 1_275_000]])
    expect(lines(w).filter(one => one.event === 'ping').map(one => [one.helper, one.outcome, one.at])).toEqual([['helper-z', 'reused', 1_275_000]])
  })

  test('a ping refused once and accepted at the next tick is a normal ping', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    answer(w, 'helper-a', thrown(), emptyReply())
    await at(w, 544_999)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000, 1_275_000])
    expect(lines(w)).toEqual([
      expect.objectContaining({ event: 'skip', reason: 'refused', at: 1_270_000 }),
      expect.objectContaining({ event: 'ping', ping: 'helper-a@1275000', outcome: 'reused', launchAt: 1_275_000, delayMs: 0, spent: 6_125 }),
    ])
    expect(await statusLine($, w, 'base')).toBe('base ☀️1')
    await at(w, 545_000)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000, 1_275_000, 1_545_000])
  })
})

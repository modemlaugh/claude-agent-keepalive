// a helper that comes back while its ping runs: docs/design.md,
// "Generations". its next real request starts a new generation; the ping of
// the old one is superseded: it runs to its end, and is still owned and
// consumed, and the old generation gets no further ping.
import { describe, expect, test } from 'claude-code/testing'
import { LONG, SECOND, T0, at, pingOf, report, row, session, spawnsOf, step } from './engine-harness'

describe('a helper that comes back while its ping runs', () => {
  test("no extra ping for the old generation; the ping's later steps ended and its report consumed; the new generation's ping at its own time", { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 275 * SECOND - 1)
    const ping = pingOf(w, 'helper-a')
    // helper-a's own next request starts at T0 + 276 s.
    const helper = w.agents.find(one => one.id === 'helper-a')
    if (helper === undefined) throw new Error('no helper-a')
    helper.status = 'running'
    helper.lastRequest = { at: T0 + 276 * SECOND, model: 'claude-opus-5-5', effort: 'high', cacheTtl: '5m' }
    await at(w, 280 * SECOND)
    await step($, ping, 0)
    expect(w.steps.filter(one => one.agentId === ping).map(one => one.index)).toEqual([0])
    const later = await step($, ping, 1)
    expect(w.steps.filter(one => one.agentId === ping).map(one => one.index), 'the second request never reached the engine').toEqual([0])
    expect(later.stopReason).toBe('end_turn')
    const ended = await report($, w, ping)
    expect(typeof ended.consumed).toBe('string')
    expect(w.reports).toEqual([])
    // the new generation's ping time is T0 + 276 s + 270 s.
    await at(w, 546 * SECOND - 1)
    expect(spawnsOf(w, 'helper-a'), 'no extra ping for the old generation').toHaveLength(1)
    await at(w, 551 * SECOND - 1)
    expect(spawnsOf(w, 'helper-a')).toHaveLength(2)
    expect(w.spawns[1]?.at).toBeGreaterThanOrEqual(T0 + 546 * SECOND)
  })
})

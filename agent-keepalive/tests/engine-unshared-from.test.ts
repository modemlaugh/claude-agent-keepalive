// what the pings of an agent type show, and what 0.1.x learned: docs/design.md,
// "Calibration" (its key in the store; "Unshared agent types").
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState } from '../types'
import { ZERO_READ, answer, at, callsOf, coreState, emptyReply, endSession, logLines, row, session, thrown } from './engine-harness'
import type { World } from './engine-harness'

const unshared = (w: World) => (coreState(w) as CoreState).calibration.unshared
const marks = (w: World) => logLines(w).filter(one => one.event === 'calibrate' && one.reason === 'unshared').map(one => [one.at, one.agentType])

describe('the agent types whose pings read nothing', () => {
  test('two pings in a row that ran in time and read nothing stop the pings of their type', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a', { type: 'reader' }), row('helper-b', { type: 'reader' })] })
    answer(w, 'helper-a', emptyReply(ZERO_READ))
    answer(w, 'helper-b', emptyReply(ZERO_READ))
    await at(w, 275_000)
    w.agents.push(row('helper-c', { type: 'reader', at: 1_010_000 }))
    await at(w, 290_000)
    expect(unshared(w)).toEqual([
      { project: '/projects/demo', type: 'reader', seen: [{ id: 'helper-a@1270000', at: 1_270_000, zero: true }, { id: 'helper-b@1270000', at: 1_270_000, zero: true }] },
    ])
    expect(marks(w)).toEqual([[1_275_000, 'reader']])
    expect(callsOf(w, 'helper-c')).toEqual([])
    expect(logLines(w).filter(one => one.helper === 'helper-c').map(one => [one.event, one.reason, one.at])).toEqual([['stop', 'unshared', 1_280_000]])
  })

  test('refused pings do not mark their type', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a', { type: 'reader' }), row('helper-b', { type: 'reader' })] })
    answer(w, 'helper-a', thrown())
    answer(w, 'helper-b', thrown())
    await at(w, 275_000)
    w.agents.push(row('helper-c', { type: 'reader', at: 1_020_000 }))
    await at(w, 290_000)
    expect(callsOf(w, 'helper-c').map(one => one.at)).toEqual([1_290_000])
    expect(unshared(w)).toEqual([{ project: '/projects/demo', type: 'reader', seen: [{ id: 'helper-c@1290000', at: 1_290_000, zero: false }] }])
    expect(marks(w)).toEqual([])
  })
})

describe('what 0.1.x stored under `calibration`', () => {
  const OLD = {
    pingAfterMs: 200_000,
    delays: [30_000],
    lateness: [0],
    unshared: [{ project: '/projects/demo', type: 'reader', seen: [{ id: 'old-1', at: 1_000_000, zero: true }, { id: 'old-2', at: 1_000_000, zero: true }] }],
  }
  for (const [name, end] of [
    ['the session ends for good', ($: Parameters<typeof endSession>[0], w: World) => endSession($, w, 'other', w.sessionId)],
    ['it goes on under a new id after a /clear', ($: Parameters<typeof endSession>[0], w: World) => endSession($, w, 'clear', 'session-2')],
  ] as const) {
    test(`what 0.1.x stored under calibration stops nothing, and is the same after the session: ${name}`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a', { type: 'reader' })], store: { calibration: OLD } })
      const expectUntouched = () => {
        expect(w.store.get('calibration')).toEqual(OLD)
        expect([...new Set(w.storeKeys)]).toEqual(['calibration-from'])
        expect(w.storeSets.length).toBeGreaterThan(0)
      }
      await at(w, 274_999)
      expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000])
      expectUntouched()
      await end($, w)
      await at(w, 290_000)
      expectUntouched()
    })
  }
})

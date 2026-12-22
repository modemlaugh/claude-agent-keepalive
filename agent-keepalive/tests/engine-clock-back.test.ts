// a late call belongs to its launch even when the clock gives its id again.
import { expect, test } from 'claude-code/testing'
import { aborted, answer, at, callsOf, coreState, emptyReply, late, logLines, row, session, statusLine, thrown, T0 } from './engine-harness'
import type { CoreState } from '../types'

for (const refusal of [false, true]) {
  for (const back of [65_000, 64_999]) {
    test(`a late ${refusal ? 'refusal' : 'result'} after the clock goes back ${back} ms`, { timeoutMs: 120_000 }, async ($, on) => {
      const w = await session($, on, { agents: [row('a')], storedCalibration: { pingAfterMs: 150_000, delays: [], lateness: [] } })
      answer(w, 'a', late(refusal ? thrown() : aborted(), 60_000), late(emptyReply(), 3_000))
      answer(w, 'b', late(emptyReply(), 6_000))
      await at(w, 60_000)
      w.agents.push(row('b', { at: T0 + 55_000 }))
      await at(w, 149_999)
      w.stateSetMs = 6_000
      await at(w, 151_000)
      w.stateSetMs = undefined
      await at(w, 212_000)
      w.clockShift = -back
      await at(w, 218_500)
      expect(callsOf(w, 'a')).toHaveLength(2)
      expect(logLines(w).filter(l => l.reason === (refusal ? 'refused' : 'timeout'))).toEqual([])
      expect(logLines(w).filter(l => l.helper === 'a' && l.outcome === 'reused')).toHaveLength(1)
      expect(await statusLine($, w, 'base')).toBe('base ♨️2')
    })
  }
}

for (const refusal of [false, true]) {
  test(`an old ${refusal ? 'refusal' : 'answer'} during the new launch's save changes nothing`, { timeoutMs: 120_000 }, async ($, on) => {
    const w = await session($, on, { agents: [row('a')], storedCalibration: { pingAfterMs: 150_000, delays: [], lateness: [] } })
    answer(w, 'a', late(refusal ? thrown() : aborted(), 60_000), late(emptyReply(), 3_000))
    answer(w, 'b', late(emptyReply(), 6_000))
    await at(w, 60_000)
    w.agents.push(row('b', { at: T0 + 55_000 }))
    await at(w, 149_999)
    w.stateSetMs = 6_000
    await at(w, 151_000)
    w.stateSetMs = undefined
    await at(w, 212_000)
    w.clockShift = -65_000
    w.stateSetMs = 6_000
    await at(w, 216_500)
    expect(callsOf(w, 'a')).toHaveLength(1)
    expect(logLines(w).filter(l => l.reason === (refusal ? 'refused' : 'timeout'))).toEqual([])
    // the pending save has not landed yet; inspect its eventual state too.
    w.stateSetMs = undefined
    await at(w, 221_500)
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual(['a@1150000'])
    await at(w, 225_000)
    expect(logLines(w).filter(l => l.helper === 'a' && l.outcome === 'reused')).toHaveLength(1)
  })
}

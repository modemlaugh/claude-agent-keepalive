// calibration across sessions: docs/design.md, "Calibration" (the ping time
// is stored across sessions) and "State and reloads" (the calibration is also
// kept in $.store). the store here answers the stored calibration under any key
// that the plugin reads: the tests of the key are in engine-rulings.test.ts and
// engine-unshared-from.test.ts.
import { describe, expect, test } from 'claude-code/testing'
import type { Calibration } from '../types'
import { SECOND, T0, at, row, session } from './engine-harness'

describe('calibration across sessions', () => {
  test("the calibration is saved in $.store once a ping's delay is measured", async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 270 * SECOND - 1)
    // the write of the state that comes before the call takes 2 s.
    w.stateSetMs = 2 * SECOND
    await at(w, 272.5 * SECOND)
    w.stateSetMs = undefined
    await at(w, 285 * SECOND)
    const saved = w.storeSets.map(one => one.value).at(-1)
    expect(saved, `the store's sets: ${JSON.stringify(w.storeSets)}`).toMatchObject({
      pingAfterMs: 270_000,
      delays: [2_000],
      lateness: expect.any(Array),
    })
  })

  test('a session that starts with a stored ping time of 250 s launches at T0 + 250 s, not 270 s', async ($, on) => {
    const stored: Calibration = { pingAfterMs: 250_000, delays: [], lateness: [] }
    const w = await session($, on, { agents: [row('helper-a')], storedCalibration: stored })
    await at(w, 250 * SECOND - 1)
    expect(w.calls).toEqual([])
    await at(w, 255 * SECOND - 1)
    expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
    expect(w.calls[0]?.at).toBeGreaterThanOrEqual(T0 + 250 * SECOND)
  })
})

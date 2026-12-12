// calibration across sessions: docs/design.md, "Calibration" (the ping time
// is stored across sessions) and "State and reloads" (the calibration is also
// kept in $.store). the design names no store key, so the store here answers
// the stored calibration under any key the plugin reads.
import { describe, expect, test } from 'claude-code/testing'
import type { Calibration } from '../types'
import { SECOND, T0, at, pingOf, row, runPing, session } from './engine-harness'

describe('calibration across sessions', () => {
  test("the calibration is saved in $.store once a ping's delay is measured", async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 275 * SECOND - 1)
    const ping = pingOf(w, 'helper-a')
    const launchAt = w.spawns[0]?.at ?? 0
    await runPing($, w, ping)
    const delay = T0 + 277 * SECOND - 1 - launchAt
    await at(w, 285 * SECOND)
    const saved = w.storeSets.map(one => one.value).at(-1)
    expect(saved, `the store's sets: ${JSON.stringify(w.storeSets)}`).toMatchObject({
      pingAfterMs: 270_000,
      delays: [delay],
      lateness: expect.any(Array),
    })
  })

  test('a session that starts with a stored ping time of 250 s launches at T0 + 250 s, not 270 s', async ($, on) => {
    const stored: Calibration = { pingAfterMs: 250_000, delays: [], lateness: [] }
    const w = await session($, on, { agents: [row('helper-a')], storedCalibration: stored })
    await at(w, 250 * SECOND - 1)
    expect(w.spawns).toEqual([])
    await at(w, 255 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    expect(w.spawns[0]?.at).toBeGreaterThanOrEqual(T0 + 250 * SECOND)
  })
})

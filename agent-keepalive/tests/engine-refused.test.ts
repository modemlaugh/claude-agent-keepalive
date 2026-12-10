// a refused launch: docs/design.md, "A ping's life" (1. Launch: the wiring
// reports launchFailed), "A ping's outcome" (failed: start the back-off) and
// "The ping time" (during a back-off no ping launches). the first back-off is
// 30 s.
import { describe, expect, test } from 'claude-code/testing'
import { SECOND, T0, at, logLines, row, session, spawnsOf } from './engine-harness'

describe('a refused launch', () => {
  test('the engine answers { deny }: nothing throws, no spawn during the 30 s back-off, a failed ping line', async ($, on) => {
    // helper-b's ping time comes 10 s into the back-off helper-a's refusal
    // starts, and its cache would be cold before the back-off ends.
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b', { at: T0 + 10 * SECOND })] })
    w.spawnAnswer = 'deny'
    await at(w, 275 * SECOND - 1)
    expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
    const refusedAt = w.spawns[0]?.at ?? 0
    w.spawnAnswer = 'start'
    await w.clock.set(refusedAt + 30 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId), 'no launch during the back-off').toEqual(['helper-a'])
    const failed = logLines(w).filter(one => one.event === 'ping')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ v: 1, event: 'ping', helper: 'helper-a', gen: T0, outcome: 'failed', reason: 'launch-denied' })
  })

  test('after the back-off, a due ping launches again', async ($, on) => {
    // helper-b's ping time comes just as the back-off ends, its window open.
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b', { at: T0 + 30 * SECOND })] })
    w.spawnAnswer = 'deny'
    await at(w, 275 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    const refusedAt = w.spawns[0]?.at ?? 0
    w.spawnAnswer = 'start'
    await w.clock.set(refusedAt + 35 * SECOND)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a', 'helper-b'])
  })
})

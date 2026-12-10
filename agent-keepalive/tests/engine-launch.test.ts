// when a ping launches, and when it does not: docs/design.md, "Eligibility",
// "The ping time" and "A ping's life" (1. Launch). the plugin reads the agent
// list each tick (5 s) and forks a helper waiting on the five-minute cache at
// base + 270 s, the base being its last request's start.
import { describe, expect, test } from 'claude-code/testing'
import { PING_PROMPT } from '../hooks/core'
import { LONG, PLUGIN, SECOND, T0, at, row, session, spawnsOf } from './engine-harness'

describe('a ping launches at the ping time', () => {
  for (const status of ['waiting', 'running'] as const) {
    test(`a ${status} helper on the five-minute cache is forked once, at base + 270 s`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a', { status })] })
      await at(w, 270 * SECOND - 1)
      expect(w.spawns, 'no spawn before the ping time').toEqual([])
      // the first tick at or after T0 + 270 s.
      await at(w, 275 * SECOND - 1)
      expect(w.spawns).toHaveLength(1)
      const [spawn] = w.spawns
      expect(spawn?.at).toBeGreaterThanOrEqual(T0 + 270 * SECOND)
      expect(spawn?.subagentType).toBe('fork')
      expect(spawn?.parentAgentId).toBe('helper-a')
      expect(spawn?.prompt).toBe(PING_PROMPT)
      // the ping is in flight: no second one, to the end of the window
      // (base + 300 s - 5 s - the 10 s launch delay assumed before any is
      // measured).
      await at(w, 285 * SECOND)
      expect(w.spawns).toHaveLength(1)
    })
  }
})

// each case beside an eligible helper, so that a plugin that spawns nothing
// at all does not pass it.
describe('a helper that is not eligible gets no ping (Eligibility)', () => {
  const cases = [
    ['an idle helper', row('helper-b', { status: 'idle' })],
    ['a helper on the one-hour cache', row('helper-b', { ttl: '1h' })],
    ['a helper whose last request has no cache lifetime', row('helper-b', { ttl: null })],
    ['a helper with no request yet', row('helper-b', { at: null })],
    ["one of the plugin's own pings (spawnedBy)", row('ping-0', { parentId: 'helper-a', spawnedBy: PLUGIN, type: 'fork' })],
  ] as const
  for (const [name, other] of cases) {
    test(`${name}: no ping, while the eligible helper beside it gets one`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a'), other] })
      await at(w, 290 * SECOND)
      expect(spawnsOf(w, other.id)).toEqual([])
      expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    })
  }

  test("a helper at the engine's nesting limit ($.agent.limits().depth): no ping", async ($, on) => {
    // helper-c's depth is 2 (its parent helper-p has none), the limit 2.
    const w = await session($, on, {
      depth: 2,
      agents: [row('helper-a'), row('helper-p', { status: 'idle' }), row('helper-c', { parentId: 'helper-p' })],
    })
    await at(w, 290 * SECOND)
    expect(spawnsOf(w, 'helper-c')).toEqual([])
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
  })
})

// the control: passes on a plugin that registers nothing, so a harness that
// spawned on its own would show here.
test('a session with no helpers spawns nothing, stops nothing and shows no toast', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on)
  await at(w, 600 * SECOND)
  expect(w.spawns).toEqual([])
  expect(w.tools).toEqual([])
  expect(w.toasts).toEqual([])
})

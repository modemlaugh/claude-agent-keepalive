// when a ping launches, and when it does not: docs/design.md, "Eligibility",
// "The ping time" and "A ping's life" (1. Launch). the plugin reads the agent
// list each tick (5 s) and pings a helper waiting on the five-minute cache at
// base + 270 s, the base being its last request's start.
import { describe, expect, test } from 'claude-code/testing'
import { LONG, SECOND, T0, answer, at, callsOf, row, session } from './engine-harness'

describe('a ping launches at the ping time', () => {
  for (const status of ['waiting', 'running'] as const) {
    test(`a ${status} helper on the five-minute cache is pinged once, at base + 270 s`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a', { status })] })
      answer(w, 'helper-a', 'held')
      await at(w, 270 * SECOND - 1)
      expect(w.calls, 'no ping before the ping time').toEqual([])
      // the first tick at or after T0 + 270 s.
      await at(w, 275 * SECOND - 1)
      expect(w.calls.map(one => [one.helperId, one.at])).toEqual([['helper-a', T0 + 270 * SECOND]])
      // the ping is in flight: no second one, to the end of the window
      // (base + 300 s - 5 s - the 10 s launch delay assumed before any is
      // measured).
      await at(w, 285 * SECOND)
      expect(w.calls).toHaveLength(1)
    })
  }
})

// each case beside an eligible helper, so that a plugin that pings nothing
// at all does not pass it.
describe('a helper that is not eligible gets no ping (Eligibility)', () => {
  const cases = [
    ['an idle helper', row('helper-b', { status: 'idle' })],
    ['a helper on the one-hour cache', row('helper-b', { ttl: '1h' })],
    ['a helper whose last request has no cache lifetime', row('helper-b', { ttl: null })],
    ['a helper with no request yet', row('helper-b', { at: null })],
  ] as const
  for (const [name, other] of cases) {
    test(`${name}: no ping, while the eligible helper beside it gets one`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a'), other] })
      await at(w, 290 * SECOND)
      expect(callsOf(w, other.id)).toEqual([])
      expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
    })
  }
})

test('a tick that waits for the engine for longer than the time to the next one: no other tick runs beside it', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  await at(w, 100 * SECOND)
  let open = () => {}
  const opened = new Promise<void>(resolve => (open = resolve))
  w.onRoot = () => opened
  const reads = () => w.engineCalls.filter(one => one === 'agent.list').length
  const before = reads()
  await at(w, 130 * SECOND)
  expect(reads() - before).toBe(1)
  w.onRoot = undefined
  open()
  await at(w, 275 * SECOND)
  expect(callsOf(w, 'helper-a')).toHaveLength(1)
})

// the control: passes on a plugin that registers nothing, so a harness that
// called the model on its own would show here.
test('a session with no helpers makes no model call and shows no toast', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on)
  await at(w, 600 * SECOND)
  expect(w.calls).toEqual([])
  expect(w.toasts).toEqual([])
})

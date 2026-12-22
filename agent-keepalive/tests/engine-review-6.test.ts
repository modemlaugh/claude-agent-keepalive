import { expect, test } from 'claude-code/testing'
import { SECOND, at, callsOf, logLines, row, session } from './engine-harness'
import type { World } from './engine-harness'

const pings = (w: World) => logLines(w).filter(one => one.event === 'ping').map(one => [one.at, one.ping, one.outcome, one.reason])

test('R6 clock failure after the model answers ends quietly', { timeoutMs: 20_000 }, async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  let refused = 0
  w.onCall = () => {
    w.onClockNow = () => {
      w.onClockNow = undefined
      refused++
      throw new Error('clock refused after the answer')
    }
  }
  await at(w, 272 * SECOND)
  expect(callsOf(w, 'helper-a')).toHaveLength(1)
  expect(refused).toBe(1)
  // the result is lost: the ping fails at its deadline.
  expect(pings(w)).toEqual([])
  await at(w, 330 * SECOND - 1)
  expect(callsOf(w, 'helper-a')).toHaveLength(1)
  await at(w, 330 * SECOND)
  expect(pings(w)).toEqual([[1_330_000, 'helper-a@1270000', 'failed', 'deadline']])
})

test('a clock that fails just before the call: no call, and the ping fails at its deadline', { timeoutMs: 20_000 }, async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  await at(w, 270 * SECOND - 1)
  let refused = 0
  // the first read after the tick's write of the state is the ping's start.
  w.onStateSet = () => {
    w.onStateSet = undefined
    w.onClockNow = () => {
      w.onClockNow = undefined
      refused++
      throw new Error('clock refused before the call')
    }
  }
  await at(w, 270 * SECOND)
  expect(refused).toBe(1)
  expect(w.calls).toEqual([])
  await at(w, 330 * SECOND)
  expect(w.calls).toEqual([])
  expect(pings(w)).toEqual([[1_330_000, 'helper-a@1270000', 'failed', 'deadline']])
  expect(logLines(w).filter(one => one.reason === 'refused')).toEqual([])
})

test('R6 tick clock failure is caught and the next tick runs (control)', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  let refused = 0
  w.onClockNow = () => {
    w.onClockNow = undefined
    refused++
    throw new Error('tick clock refused')
  }
  await at(w, 272 * SECOND)
  expect(refused).toBe(1)
  expect(w.calls.length).toBe(1)
})

test('R6 detached old log cleanup failure is caught (control)', async ($, on) => {
  let refused = 0
  const w = await session($, on, { onCleanup: () => {
    refused++
    throw new Error('cleanup refused')
  } })
  await at(w, SECOND)
  expect(refused).toBe(1)
})

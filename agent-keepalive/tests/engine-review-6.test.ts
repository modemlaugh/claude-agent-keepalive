import { expect, test } from 'claude-code/testing'
import { SECOND, at, coreState, row, session } from './engine-harness'

test('R6 launch clock failure after spawn answers ends quietly', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')], pingStart: 'spawn' })
  let refused = 0
  w.onSpawnAnswered = () => {
    w.onClockNow = () => {
      w.onClockNow = undefined
      refused++
      throw new Error('clock refused after spawn answer')
    }
  }
  await at(w, 272 * SECOND)
  expect(w.spawns.length).toBe(1)
  expect(refused).toBe(1)
  // The next tick can map the ping from its row without the lost answer.
  await at(w, 276 * SECOND)
  expect(w.spawns.length).toBe(1)
  expect(Object.values((coreState(w) as { pings: Record<string, { pingId?: string }> }).pings).map(p => p.pingId)).toEqual(['ping-1'])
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
  expect(w.spawns.length).toBe(1)
})

test('R6 detached deadline stop failure is caught (control)', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  await at(w, 272 * SECOND)
  let refused = 0
  w.onStop = () => {
    refused++
    throw new Error('stop refused')
  }
  await at(w, 336 * SECOND)
  expect(refused).toBe(1)
  expect(Object.keys((coreState(w) as { pings: object }).pings)).toEqual([])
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

import { test, expect } from 'claude-code/testing'
import type { CoreState } from '../types'
import { calibration } from './core-fixtures'
import { session, at, coreState, row, step, pingOf, acrossReload, endSession, logOf, T0 } from './engine-harness'
const marks = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'a', at: T0, zero: true }, { id: 'b', at: T0, zero: true }] }, { project: '/projects/other', type: 'y', seen: [{ id: 'a', at: T0, zero: true }] }]
const state = (w: Parameters<typeof coreState>[0]) => coreState(w) as CoreState

test('B4 B5 wiring reads root every tick after list and limits, before store, retaining it on failure', async ($, on) => {
  const w = await session($, on, { agents: [row('h')] })
  const order: string[] = []
  w.onList = () => { order.push('list') }
  w.onRoot = () => { order.push('root') }
  w.onLimits = () => { order.push('limits') }
  w.onStoreGet = () => { order.push('store') }
  w.isRootBroken = true
  await at(w, 5000)
  expect(state(w).project).toBeUndefined()
  w.isRootBroken = false
  w.project = '/projects/other'
  order.length = 0
  await at(w, 10000)
  expect(order.slice(0, 4)).toEqual(['list', 'limits', 'root', 'store'])
  expect(state(w).project).toBe('/projects/other')
  w.isRootBroken = true
  await at(w, 15000)
  expect(state(w).project).toBe('/projects/other')
})

test('B7 B10 other project entries survive start tick and save; store marks and project change log at tick', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, storedCalibration: calibration({ unshared: marks }), agents: [row('h')] })
  expect(state(w).calibration.unshared).toEqual(marks)
  await at(w, 271000)
  expect(logOf(w, w.sessionId).filter(l => l.agentType === 'x').map(l => l.reason)).toEqual(['unshared'])
  w.project = '/projects/new'
  await at(w, 275000)
  expect(logOf(w, w.sessionId).filter(l => l.agentType === 'x').map(l => [l.at, l.reason])).toEqual([[T0 + 5000, 'unshared'], [T0 + 275000, 'unshared-end']])
  await step($, pingOf(w, 'h'), 0)
  expect(state(w).calibration.unshared?.filter(e => e.type !== 'general-purpose')).toEqual(marks)
  expect((w.store.get('calibration') as CoreState['calibration']).unshared?.filter(e => e.type !== 'general-purpose')).toEqual(marks)
})

acrossReload('B11 reload retains last tick marks without repeating lines', {}, async ($, on, kept) => {
  const w = await session($, on, { kept, storedCalibration: calibration({ unshared: marks }) })
  await at(w, 5000)
  return w
}, async ($, on, kept) => {
  const w = await session($, on, { kept })
  await at(w, 10000)
  expect(logOf(w, w.sessionId).filter(l => l.agentType === 'x')).toHaveLength(1)
  expect(state(w).unsharedMarked).toEqual(['x'])
})

for (const event of [true, false]) test(`B11 session change clears tick marks, event ${event}`, async ($, on) => {
  const w = await session($, on, { storedCalibration: calibration({ unshared: marks }) })
  await at(w, 5000)
  if (event) await endSession($, w, 'clear', 'session-2')
  else w.sessionId = 'session-2'
  await at(w, 10000)
  expect(logOf(w, 'session-2').filter(l => l.agentType === 'x').map(l => [l.at, l.reason])).toEqual([[T0 + 10000, 'unshared']])
})

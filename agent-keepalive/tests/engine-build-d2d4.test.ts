import { test, expect } from 'claude-code/testing'
import type { CoreState, Calibration } from '../types'
import { calibration, config } from './core-fixtures'
import { acrossReload, session, at, row, step, pingOf, coreState, toolCall, endSession, T0 } from './engine-harness'
const marked = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'a', at: T0, zero: true }, { id: 'b', at: T0, zero: true }] }]

test('empty string helper type reaches each ping observation', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('h', { type: '' })] })
  await at(w, 271000)
  await step($, pingOf(w, 'h'), 0)
  expect((coreState(w) as CoreState).calibration.unshared![0]!.type).toBe('')
})

acrossReload('resumed full local mark survives empty store', {}, async ($, on, kept) => {
  const w = await session($, on, { kept, storedCalibration: calibration({ unshared: marked }) })
  await at(w, 5000)
  kept.store.set('calibration', calibration({ unshared: [] }))
  return w
}, async ($, on, kept) => {
  const w = await session($, on, { kept })
  expect((coreState(w) as CoreState).calibration.unshared).toEqual(marked)
})

for (const trigger of ['tool', 'session'] as const) test(`${trigger} does not import store between ticks`, async ($, on) => {
  const w = await session($, on, { agents: [row('h')] })
  await at(w, 271000)
  w.store.set('calibration', calibration({ unshared: marked }))
  if (trigger === 'tool') { await toolCall($, pingOf(w, 'h')); await step($, pingOf(w, 'h'), 0) }
  else { await endSession($, w, 'clear', 'session-2'); await step($, pingOf(w, 'h'), 0) }
  expect((coreState(w) as CoreState).calibration.unshared?.some(e => e.type === 'x') ?? false).toBe(false)
})

test('save drops expired stored facts before union', async ($, on) => {
  const w = await session($, on, { agents: [row('h')] })
  await at(w, 271000)
  w.store.set('calibration', calibration({ unshared: [{ project: '/projects/demo', type: 'old', seen: [{ id: 'old', at: T0 - config().unsharedForgetMs, zero: true }] }] }))
  await step($, pingOf(w, 'h'), 0)
  expect((w.store.get('calibration') as Calibration).unshared?.some(e => e.type === 'old')).toBe(false)
})

test('save restores missing calibration when local text has not changed', async ($, on) => {
  const w = await session($, on)
  await at(w, 110000)
  const before = w.storeSets.length
  w.store.delete('calibration')
  // A full window of zero lateness leaves the local calibration text unchanged.
  await at(w, 115000)
  expect(w.storeSets.length).toBeGreaterThan(before)
  expect(w.store.has('calibration')).toBe(true)
})

test('startup normalizes stored entries before the first core state write', async ($, on) => {
  const w = await session($, on, { storedCalibration: calibration({ unshared: 'malformed' as never }) })
  const writes = w.stateSets.filter(s => s.key === 'core').map(s => (s.value as CoreState).calibration.unshared)
  expect(writes.length).toBeGreaterThan(0)
  expect(writes.every(entries => Array.isArray(entries) && entries.length === 0)).toBe(true)
})

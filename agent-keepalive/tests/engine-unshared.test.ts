import { expect, test } from 'claude-code/testing'
import { ZERO_READ, answer, at, row, session, coreState, emptyReply, endSession, release, T0 } from './engine-harness'
import type { CoreState } from '../types'

test('stored marks survive session start and row types prevent launches', async ($, on) => {
  const unshared = [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: 1000000, zero: true }, { id: 'seed1', at: 1000000, zero: true }] }]
  const w = await session($, on, { agents: [row('a', { type: 'restricted' })], storedCalibration: { pingAfterMs: 270000, delays: [], lateness: [], unshared } })
  await at(w, 275000)
  expect(w.calls).toEqual([])
  expect((coreState(w) as CoreState).calibration.unshared).toEqual(unshared)
  expect(w.storeSets.at(-1)?.value).toMatchObject({ unshared })
})
test('store merges counts and marks by type beside the earlier ping time', async ($, on) => {
  const w = await session($, on, { storedCalibration: { pingAfterMs: 270000, delays: [], lateness: [], unshared: [{ project: '/projects/demo', type: 'same', seen: [{ id: 'seed0', at: 1000000, zero: true }] }] } })
  w.store.set('calibration-from', { pingAfterMs: 250000, delays: [], lateness: [], unshared: [{ project: '/projects/demo', type: 'same', seen: [{ id: 'seed0', at: 1000000, zero: true }, { id: 'seed1', at: 1000000, zero: true }] }, { project: '/projects/demo', type: 'other', seen: [{ id: 'seed0', at: 1000000, zero: true }] }] })
  await at(w, 15000)
  expect(w.storeSets.at(-1)?.value).toMatchObject({ pingAfterMs: 250000, unshared: [{ project: '/projects/demo', type: 'other', seen: [{ id: 'seed0', at: 1000000, zero: true }] }, { project: '/projects/demo', type: 'same', seen: [{ id: 'seed0', at: 1000000, zero: true }, { id: 'seed1', at: 1000000, zero: true }] }] })
})

test('learned counts and marks persist and a new session starts with them', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a', { type: 'restricted' }), row('b', { type: 'restricted' })] })
  for (const id of ['a', 'b']) answer(w, id, 'held')
  await at(w, 275000)
  for (const id of ['a', 'b']) {
    await release(w, id, emptyReply(ZERO_READ))
    const saved = w.storeSets.at(-1)?.value as { unshared?: { seen: unknown[] }[] }
    expect(saved.unshared?.[0]?.seen.length).toBe(id === 'a' ? 1 : 2)
  }
  await endSession($, w, 'clear', 'session-2')
  w.agents = [row('c', { type: 'restricted', at: T0 + 280000 })]
  await at(w, 560000)
  expect(w.calls.map(one => one.helperId)).toEqual(['a', 'b'])
  expect((coreState(w) as CoreState).calibration.unshared?.[0]?.seen.length).toBe(2)
})

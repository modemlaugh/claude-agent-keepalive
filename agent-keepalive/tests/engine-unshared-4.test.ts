// probes of round 4 of the review of #28 (candidate 3f0afaf). each test states
// what the design or the issue's ruling says; a pass means the candidate holds it.
import { expect, test } from 'claude-code/testing'
import { SECOND, SESSION, T0, ZERO_READ, acrossReload, answer, at, callsOf, coreState, emptyReply, logOf, release, row, session } from './engine-harness'
import type { Kept, World } from './engine-harness'
import type { Calibration, CoreState } from '../types'
import { initialState } from '../hooks/core'
import { DUE, REWRITTEN, calibration, helper, wholePing } from './core-fixtures'

const unsharedOf = (w: World) => (coreState(w) as CoreState).calibration.unshared

// U28-r4-1: "in a row" is the order of the results' times, whatever order the
// sessions learn them in. this session's reuse comes at 291 s, between another
// session's zero reads at 280 s and at 292 s.
test("U28-r4-1b: a reuse between another session's two zero reads leaves the type unmarked", async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('b', { at: T0 + 15 * SECOND })] })
  answer(w, 'b', 'held')
  await at(w, 291 * SECOND)
  await release(w, 'b')
  await at(w, 292 * SECOND)
  // another session's two zero reads, saved beside this one's reuse.
  const stored = w.store.get('calibration-from') as Calibration
  w.store.set('calibration-from', { ...stored, unshared: [{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'remote-z', at: T0 + 280 * SECOND, zero: true }, { id: 'remote-a', at: T0 + 292 * SECOND, zero: true }] }] })
  await at(w, 296 * SECOND)
  expect(unsharedOf(w)).toEqual([{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'b@1285000', at: 1_291_000, zero: false }, { id: 'remote-a', at: 1_292_000, zero: true }] }])
  w.agents.push(row('d', { at: T0 + 296 * SECOND }))
  await at(w, (296 + 280) * SECOND)
  expect(callsOf(w, 'd')).toHaveLength(1)
})

class ReadFault extends Map<string, unknown> {
  fail = false
  override get(key: string): unknown {
    if (this.fail) throw new Error('injected read failure')
    return super.get(key)
  }
}
const marked = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'remote-1', at: T0, zero: true }, { id: 'remote-2', at: T0, zero: true }] }]
const steady = () => calibration({ lateness: Array(20).fill(0), unshared: marked })

acrossReload('failed session-start store read preserves resumed observations', {},
  async ($, on, kept) => {
    const store = new ReadFault()
    kept.store = store
    store.set('calibration-from', steady())
    const w = await session($, on, { kept, storedCalibration: steady() })
    store.fail = true
    return w
  },
  async ($, on, kept) => {
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual(marked)
    expect(w.storeSets).toEqual([])
  },
)

test('failed save read writes nothing and retries next tick', async ($, on) => {
  const store = new ReadFault()
  const kept: Kept = { state: new Map(), files: new Map(), store, agents: [], now: null }
  const w = await session($, on, { helpersAfterFirstTick: true, kept, agents: [row('a')] })
  answer(w, 'a', 'held')
  await at(w, 275000)
  const count = w.storeSets.length
  store.fail = true
  await release(w, 'a')
  expect(w.storeSets.length).toBe(count)
  expect((coreState(w) as CoreState).calibration.unshared?.[0]?.seen[0]?.zero).toBe(false)
  store.fail = false
  await at(w, 280000)
  expect(w.storeSets.length).toBeGreaterThan(count)
})

for (const field of ['pingAfterMs', 'unshared'] as const) test(`save repairs stale ${field} with unchanged local calibration`, async ($, on) => {
  const w = await session($, on, { store: { 'calibration-from': steady() } })
  await at(w, 5000)
  const stored = w.store.get('calibration-from') as ReturnType<typeof steady>
  w.store.set('calibration-from', { ...stored, [field]: field === 'pingAfterMs' ? 280000 : [{ project: '/projects/demo', type: 'x', seen: [{ id: 'remote-1', at: T0, zero: true }] }] })
  const count = w.storeSets.length
  await at(w, 10000)
  expect(w.storeSets.length).toBeGreaterThan(count)
  expect(w.store.get('calibration-from')).toEqual(stored)
})

test('tick expires individual observations and stored marks emit tick transitions', async ($, on) => {
  const forget = 2592000000
  const entries = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'older', at: T0 - forget + 5000, zero: true }, { id: 'newer', at: T0, zero: true }] }]
  const w = await session($, on, { storedCalibration: calibration({ unshared: entries }) })
  await at(w, 5000)
  expect((coreState(w) as CoreState).calibration.unshared).toEqual(entries)
  await at(w, 10000)
  expect((coreState(w) as CoreState).calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [entries[0]!.seen[1]!] }])
  expect(logOf(w, SESSION).filter(l => l.event === 'calibrate' && l.agentType === 'x').map(l => [l.at, l.reason])).toEqual([[T0 + 5000, 'unshared'], [T0 + 10000, 'unshared-end']])
})

test('U28-1 reuse reset must persist for the next session', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a', { type: 'general-purpose' })], storedCalibration: calibration({
    unshared: [{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'seed', at: T0, zero: true }] }],
  }) })
  await at(w, 275000)
  expect((coreState(w) as CoreState).calibration.unshared?.[0]?.seen.at(-1)?.zero).toBe(false)
  const stored = w.store.get('calibration-from') as Calibration
  const nextBase = T0 + 300000
  const next = wholePing(initialState('new', stored), nextBase + DUE,
    [{ ...helper('b', nextBase), type: 'general-purpose' }], nextBase + DUE + 1000, REWRITTEN)
  const observations = next.state.calibration.unshared?.[0]?.seen ?? []
  expect(observations.length === 2 && observations.every(o => o.zero)).toBe(false)
})

acrossReload('failed start read leaves even boundary-aged resumed observations unchanged', {},
  async ($, on, kept) => {
    const store = new ReadFault()
    const entries = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'boundary', at: T0 - 2592000000, zero: true }] }]
    store.set('calibration-from', calibration({ unshared: entries }))
    kept.store = store
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual(entries)
    store.fail = true
    return w
  },
  async ($, on, kept) => {
    // Reload after a pause, before any new tick. A failed read itself must
    // leave the resumed observations alone; the next tick owns expiry.
    kept.now! += 1
    const before = (kept.state.get('agent-keepalive/core/')!.value as CoreState).calibration.unshared
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual(before)
    await at(w, 5001)
    expect((coreState(w) as CoreState).calibration.unshared).toEqual([])
  },
)

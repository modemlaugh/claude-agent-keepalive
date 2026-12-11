import { expect, test } from 'claude-code/testing'
import type { Calibration, CoreState, UnsharedEntry } from '../types'
import { calibration } from './core-fixtures'
import { acrossReload, session, at, row, step, pingOf, coreState, report, T0, statusLine } from './engine-harness'

const entries = (type: string, id: string, at = T0): UnsharedEntry[] => [{ project: '/projects/demo', type, seen: [{ id, at, zero: true }] }]
const own = (w: Parameters<typeof coreState>[0]) => (coreState(w) as CoreState).calibration.unshared ?? []

for (const variant of ['empty', 'older', 'other-type'] as const) acrossReload(`start retains resumed facts against ${variant} store`, {},
  async ($, on, kept) => {
    const w = await session($, on, { helpersAfterFirstTick: true, kept, agents: [row('h')] })
    await at(w, 271000)
    await step($, pingOf(w, 'h'), 0)
    const local = own(w)
    expect(local.length).toBe(1)
    kept.store.set('calibration', calibration({ unshared: variant === 'empty' ? [] : entries(variant === 'older' ? 'general-purpose' : 'other', 'remote') }))
    return w
  },
  async ($, on, kept) => {
    const before = (kept.state.get('agent-keepalive/core/')!.value as CoreState).calibration.unshared!
    const w = await session($, on, { kept })
    const expected = before[0]!
    expect(own(w).find(e => e.type === expected.type)?.seen.some(o => o.id === expected.seen[0]!.id)).toBe(true)
    if (variant !== 'empty') expect(own(w).some(e => e.seen.some(o => o.id === 'remote'))).toBe(true)
  },
)

const malformed: unknown[] = [null, {}, 'list', 7, [null], [{ project: '/projects/demo', type: 7, seen: [] }], [{ project: '/projects/demo', type: 'x', seen: 'not-array' }], [{ project: '/projects/demo', type: 'x', seen: [{ id: 'a', at: '1000000', zero: true }] }], [{ project: '/projects/demo', type: 'x', seen: [{ id: 'a', at: T0, zero: 0 }] }]]
for (const [i, bad] of malformed.entries()) test(`startup sanitizes stored value ${i} before the first tick`, async ($, on) => {
  const w = await session($, on, { storedCalibration: calibration({ unshared: bad as never }) })
  expect((coreState(w) as CoreState).calibration.unshared).toEqual([])
  expect(await statusLine($, w, 'ready')).toBe('ready')
})

for (const sameType of [false, true]) test(`save preserves both sessions' observations, same type ${sameType}`, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('h')] })
  await at(w, 271000)
  const remote = entries(sameType ? 'general-purpose' : 'remote', 'foreign', T0 + 270500)
  w.store.set('calibration', calibration({ unshared: remote }))
  await step($, pingOf(w, 'h'), 0)
  const stored = w.store.get('calibration') as Calibration
  expect(stored.unshared?.flatMap(e => e.seen.map(o => o.id)).sort()).toEqual(['foreign', 'ping-1'])
  expect(own(w).flatMap(e => e.seen.map(o => o.id))).toEqual(['ping-1'])
  await at(w, 275000)
  expect(own(w)).toEqual(stored.unshared)
})

// Store reads at save are required, but never import those facts into core.
// The store spy counts get calls separately from inspection by the test.
class StoreSpy extends Map<string, unknown> {
  reads = 0
  override get(key: string): unknown { this.reads++; return super.get(key) }
}
test('between ticks result, start, report and spawn answer do not import stored facts', async ($, on) => {
  const store = new StoreSpy()
  const kept = { state: new Map(), files: new Map(), store, agents: [], now: null, minted: 0 }
  const w = await session($, on, { kept, agents: [row('h')], spawnAnswerMs: 2000 })
  await at(w, 271000)
  const remote = [{ project: '/projects/demo', type: 'remote', seen: [{ id: 'r1', at: T0, zero: true }, { id: 'r2', at: T0 + 1, zero: true }] }]
  store.set('calibration', calibration({ unshared: remote }))
  const coreWrites = () => w.stateSets.filter(s => s.key === 'core').length
  let reads = store.reads, writes = coreWrites()
  const checkReads = () => {
    expect(store.reads - reads).toBeLessThanOrEqual(coreWrites() - writes)
    reads = store.reads; writes = coreWrites()
  }
  // Spawn answer at 272 s; any save may read, but cannot import.
  await at(w, 272000)
  expect(own(w)).toEqual([])
  checkReads()
  const id = pingOf(w, 'h')
  // Pause inside the model answer: start has reached core, result has not.
  let open!: () => void
  w.gates.set(id, new Promise<void>(resolve => { open = resolve }))
  const started = new Promise<void>(resolve => { w.onModelStep = resolve })
  const pending = step($, id, 0)
  await started
  expect(own(w)).toEqual([])
  checkReads()
  open()
  await pending
  expect(own(w).some(e => e.type === 'remote')).toBe(false)
  checkReads()
  await report($, w, id)
  expect(own(w).some(e => e.type === 'remote')).toBe(false)
  // A save reads the store once for each core persistence. Additional imports
  // would read a second time, and would have exposed remote above.
  checkReads()
  await at(w, 275000)
  expect(own(w).find(e => e.type === 'remote')).toEqual(remote[0])
})

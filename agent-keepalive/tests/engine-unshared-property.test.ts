import { expect, test } from 'claude-code/testing'
import type { CoreState, UnsharedEntry } from '../hooks/core'
import { DEFAULT_CONFIG, initialState } from '../hooks/core'
import { calibration, unsharedRandom, unsharedReference } from './core-fixtures'
import { session, answer, coreState, at, release, row, statusLine, toolCall, T0, PLUGIN, SESSION } from './engine-harness'

const own = (w: Parameters<typeof coreState>[0]) => (coreState(w) as CoreState).calibration.unshared ?? []
class Store extends Map<string, unknown> {
  reads: string[] = []
  override get(key: string) { this.reads.push(key); return super.get(key) }
}
const rnd = unsharedRandom(59302)
const names = ['', ' x', 'x ', 'x y', 'X', 'x', '雪', 'é', '__proto__']
function lists(n: number): [UnsharedEntry[], UnsharedEntry[]] {
  const pool = names.map(type => ({ project: '/projects/demo', type, seen: Array.from({ length: 6 }, (_, i) => ({ id: `${n}-${i}`, at: T0 - 100 + Math.floor(rnd() * 90), zero: i % 2 === 0 })) }))
  return [0, 1].map(side => pool.map(e => ({ project: '/projects/demo', type: e.type, seen: e.seen.filter((_, i) => i % 3 === side || i % 3 === 2) }))) as [UnsharedEntry[], UnsharedEntry[]]
}
for (let n = 0; n < 24; n++) {
  const [local, remote] = lists(n)
  for (const resumed of [false, true]) test(`merge start seed 59302 case ${n} resumed ${resumed}`, async ($, on) => {
    const state = initialState(SESSION, calibration({ unshared: local }), DEFAULT_CONFIG)
    const kept = { state: new Map(resumed ? [[`${PLUGIN}/core/`, { value: state, version: 1 }]] : []), files: new Map<string, string>(), store: new Map<string, unknown>([['calibration-from', calibration({ unshared: remote })]]), agents: [], now: resumed ? T0 : null }
    const w = await session($, on, { kept })
    expect(own(w), `seed 59302 start ${n}`).toEqual(unsharedReference([resumed ? local : [], remote], T0, DEFAULT_CONFIG))
  })
  test(`merge tick and save seed 59302 case ${n}`, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('h')], storedCalibration: calibration({ unshared: local }) })
    answer(w, 'h', 'held')
    w.store.set('calibration-from', calibration({ unshared: remote }))
    await at(w, 5000)
    expect(own(w)).toEqual(unsharedReference([local, remote], T0 + 5000, DEFAULT_CONFIG))
    await at(w, 271000)
    const before = own(w)
    const foreign = lists(n + 100)[1]
    w.store.set('calibration-from', calibration({ unshared: foreign }))
    await release(w, 'h')
    const after = own(w)
    expect(after).toEqual(unsharedReference([before, [{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'h@1270000', at: w.clock.now(), zero: false }] }]], w.clock.now(), DEFAULT_CONFIG))
    expect((w.store.get('calibration-from') as CoreState['calibration']).unshared).toEqual(unsharedReference([after, foreign], w.clock.now(), DEFAULT_CONFIG))
  })
}

test('registered hooks read calibration only at start, tick, or inside save', async ($, on) => {
  const store = new Store()
  store.set('calibration-from', calibration())
  const w = await session($, on, { kept: { state: new Map(), files: new Map(), store, agents: [], now: null }, agents: [row('h')] })
  const check = async (action: () => Promise<unknown>) => {
    store.set('calibration-from', calibration({ unshared: lists(1000)[1] }))
    store.reads = []
    await action()
    expect(store.reads).toHaveLength(0)
  }
  await check(() => statusLine($, w, 'ready'))
  await check(() => toolCall($, 'h'))
  await check(() => $.session.end({ reason: 'clear', sessionId: SESSION } as Parameters<typeof $.session.end>[0]))
  store.reads = []
  await at(w, 5000)
  expect(store.reads.length).toBeGreaterThan(0)
})

test("a ping's result performs one save read", async ($, on) => {
  const store = new Store()
  store.set('calibration-from', calibration())
  const w = await session($, on, { kept: { state: new Map(), files: new Map(), store, agents: [], now: null }, agents: [row('h')] })
  answer(w, 'h', 'held')
  await at(w, 271000)
  store.set('calibration-from', calibration({ unshared: lists(2000)[1] }))
  store.reads = []
  await release(w, 'h')
  expect(store.reads).toEqual(['calibration-from'])
  expect(own(w).some(e => e.type === '雪')).toBe(false)
})

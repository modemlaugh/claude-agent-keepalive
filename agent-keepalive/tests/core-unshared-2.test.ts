import * as core from '../hooks/core'
// probes of the review of #28 at 229d03b (core): each states what the design
// says; a pass means the candidate holds it.
import { expect, test } from 'claude-code/testing'
import { stepFinished, stepStarted, warmCount, launched } from '../hooks/core'
import type { AgentView } from '../hooks/core'
import {
  T0, DUE, fresh, helper, calibration, config, REWRITTEN, REUSED, usage, tickAt, lines, launchOne, measure, wholePing, pingRow,
} from './core-fixtures'

const typed = (id: string, at: number, type: string | undefined): AgentView => ({ ...helper(id, at), type })

test('probe: a superseded zero-read ping counts nothing', () => {
  const a = launchOne(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p')
  // the helper's next real request while the ping runs: a new generation
  const t = tickAt(a.state, T0 + DUE + 5_000, [typed('a', T0 + DUE + 3_000, 'x'), pingRow('p', 'a', null)])
  const m = measure(t.state, 'p', T0 + DUE + 6_000, REWRITTEN)
  expect(lines(m.logs, 'ping')[0]?.superseded).toBe(true)
  expect(m.state.calibration.unshared ?? []).toEqual([])
})

test('probe: a partly ping that reads nothing (R == 0, W < P/2) counts nothing', () => {
  const r = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p', T0 + DUE + 1_000, usage({ read: 0, write: 40_000, input: 60_000 }))
  expect(lines(r.logs, 'ping')[0]?.outcome).toBe('partly')
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

test('probe: an uncached ping (R + W == 0) counts nothing', () => {
  const r = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p', T0 + DUE + 1_000, usage({ read: 0, write: 0, input: 100_000 }))
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

test('probe: a ping whose helper left the list counts nothing', () => {
  const a = launchOne(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p')
  const t = tickAt(a.state, T0 + DUE + 5_000, [pingRow('p', 'a', null)])
  expect(t.state.helpers.a).toBeUndefined()
  const m = measure(t.state, 'p', T0 + DUE + 6_000, REWRITTEN)
  expect(m.state.calibration.unshared ?? []).toEqual([])
})

test('probe: a first-step result at the deadline counts nothing', () => {
  const a = launchOne(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p')
  const s = stepStarted(a.state, { pingId: 'p', index: 0, at: T0 + DUE + 1_000 })
  const f = stepFinished(s.state, { pingId: 'p', index: 0, at: T0 + DUE + 60_000, usage: REWRITTEN, serverToolUses: 0, config: config() })
  expect(f.state.calibration.unshared ?? []).toEqual([])
})

test('probe: two zero-read pings of one type in one session mark it; a third helper of it gets one stop line and no ping', () => {
  const r1 = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REWRITTEN)
  const r2 = wholePing(r1.state, T0 + DUE + 10_000, [typed('a', T0, 'x'), typed('b', T0 + 10_000, 'x')], 'p2', T0 + DUE + 11_000, REWRITTEN)
  expect(r2.state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'p1', at: T0 + DUE + 2_000, zero: true }, { id: 'p2', at: T0 + DUE + 12_000, zero: true }] }])
  const t = tickAt(r2.state, T0 + DUE + 15_000, [typed('c', T0 + 15_000, 'x')])
  expect(lines(t.logs, 'stop', 'unshared')).toHaveLength(1)
  const t2 = tickAt(t.state, T0 + DUE + 15_000 + 10_000, [typed('c', T0 + 15_000, 'x')])
  expect(t2.launches).toEqual([])
})

test('probe: a reused ping between two zero-read pings: no mark', () => {
  const r1 = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REWRITTEN)
  const r2 = wholePing(r1.state, T0 + DUE + 10_000, [typed('a', T0, 'x'), typed('b', T0 + 10_000, 'x')], 'p2', T0 + DUE + 11_000, REUSED)
  const r3 = wholePing(r2.state, T0 + DUE + 20_000, [typed('a', T0, 'x'), typed('b', T0 + 10_000, 'x'), typed('c', T0 + 20_000, 'x')], 'p3', T0 + DUE + 21_000, REWRITTEN)
  expect(r3.state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'p2', at: T0 + DUE + 12_000, zero: false }, { id: 'p3', at: T0 + DUE + 22_000, zero: true }] }])
})

test('probe: warmCount leaves out a warm helper whose type is marked', () => {
  const r = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REUSED)
  const rows = [typed('a', T0, 'x')]
  expect(warmCount(r.state, { now: T0 + DUE + 10_000, agents: rows, config: config() })).toBe(1)
  const marked = { ...r.state, calibration: { ...r.state.calibration, unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }] } }
  expect(warmCount(marked, { now: T0 + DUE + 10_000, agents: rows, config: config() })).toBe(0)
})

test('probe: a mark expires with the default config after 30 days and not before', () => {
  const cal = calibration({ unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }] })
  const row = typed('a', T0 + 2_592_000_000, 'x')
  const kept = tickAt(fresh(cal), T0 + 2_592_000_000, [row])
  expect(kept.state.calibration.unshared).toHaveLength(1)
  const gone = tickAt(kept.state, T0 + 2_592_000_000 + 5_000, [row])
  expect(gone.state.calibration.unshared).toEqual([])
})

test('probe: three zero-read pings of one type launched on one tick: one mark, dated by the second, one calibrate line', () => {
  const rows = [typed('a', T0, 'x'), typed('b', T0, 'x'), typed('c', T0, 'x')]
  const t = tickAt(fresh(), T0 + DUE, rows)
  expect(t.launches).toHaveLength(3)
  let state = t.state
  t.launches.forEach((launch, i) => {
    state = launched(state, { key: launch.key, pingId: `p${i}`, at: T0 + DUE, config: config() }).state
  })
  const logs = []
  for (const [i, at] of [T0 + DUE + 1_000, T0 + DUE + 2_000, T0 + DUE + 3_000].entries()) {
    const m = measure(state, `p${i}`, at, REWRITTEN)
    state = m.state
    logs.push(...m.logs)
  }
  expect(state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'p1', at: T0 + DUE + 3_000, zero: true }, { id: 'p2', at: T0 + DUE + 4_000, zero: true }] }])
  expect(lines(logs, 'calibrate', 'unshared')).toHaveLength(0)
  expect(lines(tickAt(state, T0 + DUE + 5000, rows).logs, 'calibrate', 'unshared')).toHaveLength(1)
})

test('probe: the helper whose own zero-read ping marked its type (its generation suspended) logs one stop line unshared', () => {
  const r1 = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REWRITTEN)
  const rows = [typed('a', T0, 'x'), typed('b', T0 + 10_000, 'x')]
  const r2 = wholePing(r1.state, T0 + DUE + 10_000, rows, 'p2', T0 + DUE + 11_000, REWRITTEN)
  expect(r2.state.helpers.b?.mark).toBe('suspended')
  expect(r2.state.calibration.unshared?.[0]?.seen.every(o => o.zero)).toBe(true)
  const t = tickAt(r2.state, T0 + DUE + 15_000, rows)
  expect(lines(t.logs, 'stop', 'unshared').map(one => one.helper)).toEqual(['a', 'b'])
})

const merge = (a: unknown, b: unknown, now = T0) => core.mergeUnshared(a as never, b as never, { now, config: config() })
const entry = { project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }

test('missing lists preserve the other list and expiry includes unmarked entries', () => {
  expect(merge(undefined, [entry])).toEqual([entry])
  expect(merge([entry], {})).toEqual([entry])
  expect(merge([{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }] }], [], T0 + 2592000001)).toEqual([])
  expect(merge([entry], [], T0 + 2592000000)).toEqual([entry])
})
for (const bad of [null, {}, { ...entry, type: 3 }]) {
  test(`malformed entry dropped: ${JSON.stringify(bad)}`, () => expect(merge([bad], [])).toEqual([]))
}
test('reuse drops an existing mark and dates the reset by result time', () => {
  const rows = ['a', 'b', 'c'].map(id => typed(id, T0, 'x'))
  const t = tickAt(fresh(), T0 + DUE, rows)
  let state = t.state
  t.launches.forEach((l, i) => { state = launched(state, { key: l.key, pingId: `p${i}`, at: T0 + DUE, config: config() }).state })
  state = measure(state, 'p0', T0 + DUE + 1000, REWRITTEN).state
  const marked = measure(state, 'p1', T0 + DUE + 2000, REWRITTEN)
  const line = lines(tickAt(marked.state, T0 + DUE + 3500, rows).logs, 'calibrate', 'unshared')[0]!
  expect(line.pingAfterMs).toBe(marked.state.calibration.pingAfterMs)
  expect(line.fromMs).toBe(line.pingAfterMs)
  state = measure(marked.state, 'p2', T0 + DUE + 3000, REUSED).state
  expect(state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'p1', at: T0 + DUE + 3000, zero: true }, { id: 'p2', at: T0 + DUE + 4000, zero: false }] }])
})
for (const delay of [25000, 25001]) test(`late boundary ${delay}`, () => {
  const r = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p', T0 + DUE + delay, REWRITTEN)
  expect(r.state.calibration.unshared?.length ?? 0).toBe(delay === 25000 ? 1 : 0)
})

test('tick forgets unmarked observations strictly after their latest change', () => {
  const state = fresh(calibration({ unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }] }] }))
  expect(tickAt(state, T0 + 2592000000, []).state.calibration.unshared).toHaveLength(1)
  expect(tickAt(state, T0 + 2592000001, []).state.calibration.unshared).toEqual([])
})

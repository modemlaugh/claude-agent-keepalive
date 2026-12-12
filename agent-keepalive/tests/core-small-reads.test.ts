import { expect, test } from 'claude-code/testing'
import { T0, DUE, fresh, helper, launchOne, measure, tickAt, wholePing, usage, REUSED, lines } from './core-fixtures'

const row = { ...helper('a', T0), type: 'restricted' }

for (const [name, read, write, input, counts] of [
  ['exactly a tenth is excluded (control)', 10_000, 90_000, 0, false],
  ['largest integer read below a tenth counts', 10_000, 89_000, 1_001, true],
  ['well above a tenth stays rewritten and is excluded (control)', 30_000, 60_000, 10_000, false],
] as const) {
  test(name, () => {
    const r = wholePing(fresh(), T0 + DUE, [row], 'p', T0 + DUE + 1000, usage({ read, write, input }))
    expect(lines(r.logs, 'ping')[0]?.outcome).toBe('rewritten')
    expect(r.state.calibration.unshared ?? []).toEqual(counts
      ? [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'p', at: T0 + DUE + 2000, zero: true }] }]
      : [])
  })
}

test('small-read confirmed miss adds no observation (control)', () => {
  const r = wholePing(fresh(), T0 + DUE, [row], 'p', T0 + DUE + 26000, usage({ read: 5000, write: 95000, input: 0 }))
  expect(lines(r.logs, 'ping')[0]?.outcome).toBe('rewritten')
  expect(lines(r.logs, 'calibrate', 'miss')).toHaveLength(1)
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

test('small-read partly adds no observation (control)', () => {
  const r = wholePing(fresh(), T0 + DUE, [row], 'p', T0 + DUE + 1000, usage({ read: 5000, write: 40000, input: 55000 }))
  expect(lines(r.logs, 'ping')[0]?.outcome).toBe('partly')
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

test('superseded small-read rewrite adds no observation (control)', () => {
  const a = launchOne(fresh(), T0 + DUE, [row], 'p')
  const next = tickAt(a.state, T0 + DUE + 1000, [{ ...row, lastRequest: { ...row.lastRequest!, at: T0 + DUE + 500 } }])
  const r = measure(next.state, 'p', T0 + DUE + 2000, usage({ read: 5000, write: 95000, input: 0 }))
  expect(lines(r.logs, 'ping')[0]).toMatchObject({ outcome: 'rewritten', superseded: true })
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

test('reused still adds zero false (control)', () => {
  const r = wholePing(fresh(), T0 + DUE, [row], 'p', T0 + DUE + 1000, REUSED)
  expect(r.state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'p', at: T0 + DUE + 2000, zero: false }] }])
})

for (const [name, u] of [
  ['uncached', usage({ read: 0, write: 0, input: 100000 })],
  ['unknown', null],
] as const) test(`${name} adds no observation (control)`, () => {
  const r = wholePing(fresh(), T0 + DUE, [row], 'p', T0 + DUE + 1000, u)
  expect(lines(r.logs, 'ping')[0]?.outcome).toBe(name)
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

test('failed ping adds no observation (control)', () => {
  const a = launchOne(fresh(), T0 + DUE, [row], 'p')
  const r = tickAt(a.state, T0 + DUE + 60000, [row])
  expect(lines(r.logs, 'ping')[0]?.outcome).toBe('failed')
  expect(r.state.calibration.unshared ?? []).toEqual([])
})

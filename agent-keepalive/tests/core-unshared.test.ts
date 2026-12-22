import { expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG } from '../hooks/core'
import { T0, DUE, fresh, helper, launchOne, measure, one, wholePing, config, calibration, REWRITTEN, REUSED, usage, tickAt, lines } from './core-fixtures'

function ping(type: string | undefined, cal = calibration(), u = REWRITTEN, delay = 1000, cfg = config()) {
  const row = { ...helper('a', T0), type }
  const result = wholePing(fresh(cal), T0 + DUE, [row], T0 + DUE + delay, u, cfg)
  expect(result.state.helpers.a?.type).toBe(type)
  return result
}
test('an in-time zero-read rewrite counts one', () => {
  expect(ping('restricted').state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'a@1270000', at: T0 + DUE + 2000, zero: true }] }])
})
test('late misses do not count', () => {
  const cal = calibration({ unshared: [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: T0, zero: true }] }] })
  expect(ping('restricted', cal, REWRITTEN, 26000).state.calibration.unshared).toEqual(cal.unshared)
})
test('a small partial read counts as reading nothing', () => {
  const cal = calibration({ unshared: [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: T0, zero: true }] }] })
  expect(ping('restricted', cal, usage({ read: 1, write: 99999, input: 0 })).state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'a@1270000', at: T0 + DUE + 2000, zero: true }] }])
})
test('reuse resets the count', () => {
  expect(ping('restricted', calibration({ unshared: [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: T0, zero: true }] }] }), REUSED).state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'a@1270000', at: T0 + DUE + 2000, zero: false }] }])
})
for (const type of ['restricted', '__proto__', 'constructor', 'toString']) {
  test(`threshold marks and logs once for ${type}`, () => {
    const m = ping(type, calibration({ unshared: [{ project: '/projects/demo', type, seen: [{ id: 'seed0', at: T0, zero: true }] }] }))
    expect(m.state.calibration.unshared).toEqual([{ project: '/projects/demo', type, seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'a@1270000', at: T0 + DUE + 2000, zero: true }] }])
    expect(lines(m.logs, 'calibrate', 'unshared')).toHaveLength(0)
    const row = { ...helper('b', T0), type }
    const t = tickAt(m.state, T0 + DUE + 5000, [row])
    expect(lines(t.logs, 'calibrate', 'unshared')[0]?.agentType).toBe(type)
    expect(t.launches).toEqual([])
    expect(lines(t.logs, 'stop', 'unshared')).toHaveLength(1)
    expect(lines(tickAt(t.state, T0 + DUE + 10000, [row]).logs, 'stop', 'unshared')).toEqual([])
    expect(lines(tickAt(t.state, T0 + DUE + 10000, [{ ...row, lastRequest: { ...row.lastRequest!, at: T0 + 1 } }]).logs, 'stop', 'unshared')).toHaveLength(1)
  })
}
test('unknown types neither count nor block', () => {
  expect(ping(undefined).state.calibration.unshared ?? []).toEqual([])
  const row = helper('a', T0)
  expect(tickAt(fresh(calibration({ unshared: [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }] })), T0 + DUE, [row]).launches).toHaveLength(1)
  expect(DEFAULT_CONFIG.maxUnsharedPings).toBe(2)
})
test('expiry drops mark and count and restores eligibility, strictly after duration', () => {
  const markedAt = T0 - DEFAULT_CONFIG.unsharedForgetMs + DUE
  const cal = calibration({ unshared: [{ project: '/projects/demo', type: 'restricted', seen: [{ id: 'seed0', at: markedAt, zero: true }, { id: 'seed1', at: markedAt, zero: true }] }] })
  const row = { ...helper('a', T0), type: 'restricted' }
  const exact = tickAt(fresh(cal), T0 + DUE, [row])
  expect(exact.launches).toEqual([])
  const expired = tickAt(exact.state, T0 + DUE + 1, [row])
  expect(expired.state.calibration.unshared).toEqual([])
  expect(expired.launches).toHaveLength(1)
})
test('threshold and expiry use config', () => {
  const cfg = config({ maxUnsharedPings: 1, unsharedForgetMs: 10 })
  const m = ping('restricted', calibration(), REWRITTEN, 1000, cfg)
  expect(m.state.calibration.unshared?.[0]?.seen.every(o => o.zero)).toBe(true)
  expect(tickAt(m.state, T0 + DUE + 2011, [], cfg).state.calibration.unshared).toEqual([])
})
test("a result whose id the type's entry already holds adds no second observation", () => {
  const seen = [{ id: 'helper-a@1270000', at: 1_272_000, zero: true }]
  const a = launchOne(fresh(), 1_270_000, [{ ...helper('helper-a', 1_000_000), type: 'restricted' }])
  a.state.calibration.unshared = [{ project: '/projects/demo', type: 'restricted', seen }]
  const r = measure(a.state, a.id, 1_271_000, REWRITTEN)
  expect(one(lines(r.logs, 'ping')).outcome).toBe('rewritten')
  expect(r.state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'restricted', seen }])
})

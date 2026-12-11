import { test, expect } from 'claude-code/testing'
import { mergeUnshared, warmCount } from '../hooks/core'
import { fresh, calibration, config, helper, wholePing, launchOne, measure, T0, DUE, REUSED } from './core-fixtures'

test('merge retains full string type names and rejects object observation lists', () => {
  const type = 'a'.repeat(40)
  const e = { project: '/projects/demo', type, seen: [{ id: 'p', at: T0, zero: true }] }
  expect(mergeUnshared([e], [], { now: T0, config: config() })).toEqual([e])
  expect(mergeUnshared([{ project: '/projects/demo', type: 'x', seen: { p: e.seen[0] } }] as never, [], { now: T0, config: config() })).toEqual([])
})

test('warm count compares type names exactly', () => {
  const rows = [{ ...helper('h', T0), type: ' x ' }]
  const r = wholePing(fresh(), T0 + DUE, rows, 'p', T0 + DUE, REUSED)
  r.state.calibration.unshared = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'a', at: T0, zero: true }, { id: 'b', at: T0, zero: true }] }]
  expect(warmCount(r.state, { agents: rows, now: T0 + DUE + 2000, config: config() })).toBe(1)
})

test('every launch retains its type, including later pings in a generation', () => {
  const rows = [{ ...helper('h', T0), type: 'x' }]
  const r = wholePing(fresh(), T0 + DUE, rows, 'p1', T0 + DUE, REUSED)
  const next = launchOne(r.state, T0 + 2 * DUE, rows, 'p2')
  expect(Object.values(next.state.pings)[0]!.type).toBe('x')
})

test('insertion ties use string id order', () => {
  const at = T0 + DUE + 1000
  const s = fresh(calibration({ unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'p10', at, zero: true }] }] }))
  const r = launchOne(s, T0 + DUE, [{ ...helper('h', T0), type: 'x' }], 'p2')
  const end = measure(r.state, 'p2', at - 1000, REUSED)
  expect(end.state.calibration.unshared![0]!.seen.map(o => o.id)).toEqual(['p10', 'p2'])
})

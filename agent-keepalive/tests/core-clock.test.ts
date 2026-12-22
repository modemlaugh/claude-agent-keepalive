// docs/design.md, Terms and Edge cases: Pings and helpers.
import { test, expect } from 'claude-code/testing'
import { pingSettled } from '../hooks/core'
import type { UnsharedEntry } from '../hooks/core'
import { fresh, helper, tickAt, config, usage, lines, one } from './core-fixtures'

test('a healthy ping after a clock rollback ends the type mark', () => {
  const cfg = config()
  const row = (id: string, at: number) => ({ ...helper(id, at, { status: 'waiting' }), type: 'reviewer' })
  let s = tickAt(fresh(), 0, []).state
  const first = tickAt(s, 270000, [row('a', 0)])
  s = pingSettled(first.state, { id: one(first.launches).id, at: 270001, requestAt: 270000, result: { ran: true, usage: usage({ read: 0, write: 100000, input: 0 }) }, config: cfg }).state
  // The clock goes back; a new helper request creates a new generation.
  s = tickAt(s, 260000, [row('a', -1000), row('b', 0)]).state
  const again = tickAt(s, 270000, [row('a', -1000), row('b', 0)])
  expect(again.launches).toHaveLength(2)
  s = again.state
  for (const id of ['b', 'a']) {
    const launch = again.launches.find(l => l.helperId === id)!
    s = pingSettled(s, { id: launch.id, at: id === 'b' ? 270001 : 270002, requestAt: 270000, result: { ran: true, usage: usage({ read: id === 'a' ? 100000 : 0, write: id === 'a' ? 0 : 100000, input: 0 }) }, config: cfg }).state
  }
  const seen = s.calibration.unshared!.find(e => e.type === 'reviewer')!.seen
  const next = tickAt(s, 275000, [row('a', -1000), row('b', 0), row('c', 1000)])
  expect(next.launches.some(l => l.helperId === 'c')).toBe(true)
  expect(seen.some(o => o.zero === false)).toBe(true)
  expect(next.logs.some(l => l.reason === 'unshared')).toBe(false)
})

for (const held of [0, 1, 2]) {
  test(`launch time skips ${held} observed ids across projects and types`, () => {
    const s = fresh()
    s.calibration.unshared = [null, { project: '/other', type: 'other', seen: [null,
      ...Array.from({ length: held }, (_, i) => ({ id: `a@${270000 + i}`, at: 270000, zero: true }))] }] as unknown as UnsharedEntry[]
    const out = tickAt(s, 270000, [helper('a', 0, { status: 'waiting' })])
    const id = `a@${270000 + held}`
    expect(out.launches).toEqual([{ id, helperId: 'a' }])
    expect(out.state.pings[id]!.launchAt).toBe(270000 + held)
    const ended = pingSettled(out.state, { id, at: 270010, requestAt: 270005, result: { ran: true, usage: usage({ read: 100000, write: 0, input: 0 }) }, config: config() })
    expect(one(lines(ended.logs, 'ping')).launchAt).toBe(270000 + held)
    expect(tickAt(out.state, 330000 + held - 1, []).state.pings[id]).toBeDefined()
    expect(tickAt(out.state, 330000 + held, []).state.pings[id]).toBeUndefined()
  })
}

// docs/design.md, "State and reloads" and "Edge cases", "A reload": the first
// tick that a copy of the wiring runs closes the pings that the state has in
// flight, before it decides anything else.
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState } from '../hooks/core'
import { config, fresh, helper, launchOne, lines, one, tickAt } from './core-fixtures'

const A = [helper('helper-a', 1_000_000)]
const launched = () => launchOne(fresh(), 1_270_000, A)
const firstTick = (s: CoreState, now: number, agents = A) => tickAt(s, now, agents, config(), true)

describe('A reload while a ping runs', () => {
  test('the first tick closes the pings in flight, and its helper can launch on that tick', () => {
    const t = firstTick(launched().state, 1_277_000)
    expect(t.logs[0]).toEqual({
      v: 1,
      at: 1_277_000,
      event: 'ping',
      session: 'session-1',
      helper: 'helper-a',
      gen: 1_000_000,
      model: 'claude-opus-5-5',
      ttl: '5m',
      ping: 'helper-a@1270000',
      launchAt: 1_270_000,
      latenessMs: 0,
      outcome: 'failed',
      reason: 'reload',
      spent: 0,
      pingAfterMs: 270_000,
    })
    expect(t.launches).toEqual([{ id: 'helper-a@1277000', helperId: 'helper-a' }])
    expect(Object.keys(t.state.pings)).toEqual(['helper-a@1277000'])
    expect(t.state.helpers['helper-a']?.base).toBe(1_000_000)
    expect(t.state.helpers['helper-a']?.pings).toBe(2)
    expect(t.state.backoffMs).toBe(0)
  })

  test('a ping past its deadline at the first tick is closed with reason reload, and a back-off that runs goes on', () => {
    const { state } = launched()
    for (const [backoffMs, backoffUntil] of [[0, 0], [30_000, 1_400_000]] as const) {
      const t = firstTick({ ...state, backoffMs, backoffUntil }, 1_335_000)
      expect(t.logs.map(l => [l.event, l.reason])).toEqual([['ping', 'reload'], ['stop', 'cold']])
      expect([t.state.backoffMs, t.state.backoffUntil]).toEqual([backoffMs, backoffUntil])
    }
  })

  const moved = [helper('helper-a', 1_273_000)]
  test('a closed ping is superseded when the state holds a newer generation', () => {
    const known = tickAt(launched().state, 1_275_000, moved)
    const t = firstTick(known.state, 1_280_000, moved)
    const line = one(lines(t.logs, 'ping'))
    expect([line.reason, line.superseded, line.gen, 'spent' in line]).toEqual(['reload', true, 1_000_000, false])
    expect(t.state.helpers['helper-a']).toMatchObject({ gen: 1_273_000, base: 1_273_000 })
    expect(t.launches).toEqual([])
  })
  test('a closed ping is not superseded when only the list shows a newer generation', () => {
    const t = firstTick(launched().state, 1_280_000, moved)
    const line = one(lines(t.logs, 'ping'))
    expect([line.reason, 'superseded' in line, line.gen, line.spent]).toEqual(['reload', false, 1_000_000, 0])
    expect(t.state.helpers['helper-a']).toMatchObject({ gen: 1_273_000, base: 1_273_000 })
    expect(t.launches).toEqual([])
  })

  test('the closed pings come first, in ascending order of helper id, with the ping time in force before the tick', () => {
    // a lateness of 20000 at the first tick moves the ping time: bound = 300000 - 5000 - 10000 - 5000 - 20000
    const rows = ['helper-b', 'helper-a'].map(id => helper(id, 1_000_000))
    const t = firstTick(tickAt(fresh(), 1_270_000, rows).state, 1_295_000, rows)
    expect(t.logs.map(l => [l.event, l.helper, l.reason, l.pingAfterMs])).toEqual([
      ['ping', 'helper-a', 'reload', 270_000],
      ['ping', 'helper-b', 'reload', 270_000],
      ['calibrate', undefined, 'delay', 260_000],
      ['stop', 'helper-a', 'cold', undefined],
      ['stop', 'helper-b', 'cold', undefined],
    ])
  })
})

test('reload releases every occupied slot before launching on the same tick', () => {
  const rows = Array.from({ length: config().maxInFlight }, (_, i) => helper(`helper-${i}`, 1_000_000))
  const before = tickAt(fresh(), 1_270_000, rows)
  expect(before.launches).toHaveLength(config().maxInFlight)
  const after = firstTick(before.state, 1_275_000, rows)
  expect(after.launches).toEqual(rows.map(r => ({ id: `${r.id}@1275000`, helperId: r.id })))
  expect(lines(after.logs, 'ping', 'reload')).toHaveLength(config().maxInFlight)
})

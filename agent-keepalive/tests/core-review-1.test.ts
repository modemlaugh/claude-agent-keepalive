import { describe, expect, test } from 'claude-code/testing'
import { initialState, pingRefused, pingSettled, tick } from '../hooks/core'
import type { AgentView, CoreState } from '../hooks/core'
import {
  DUE,
  PARTLY_LARGE,
  PARTLY_SMALL,
  REUSED,
  T0,
  config,
  fail,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  one,
  tickAt,
} from './core-fixtures'

const A = [helper('helper-a', T0)]
const L0 = T0 + DUE
const R0 = L0 + 1_000

describe('B-claude-1: a result that comes after the deadline (a clock jump), before the tick', () => {
  // the machine sleeps 10 minutes between the launch (tick at L0) and the ping's start; the result
  // reaches the core before the first tick after the wake.
  const late = () => {
    const a = launchOne(fresh(), L0, A)
    return measure(a.state, a.id, L0 + 600_000, REUSED)
  }
  test('it counts as failed with reason deadline, and records no delay sample', () => {
    const f = late()
    expect(f.logs).toEqual([])
    const line = one(lines(tickAt(f.state, L0 + 602_000, A).logs, 'ping'))
    expect([line.outcome, line.reason]).toEqual(['failed', 'deadline'])
    expect(f.state.calibration.delays).toEqual([])
  })
  test('harm: a helper of the next session still gets its ping (on the candidate: never again, in any session)', () => {
    const f = late()
    const cal = tickAt(f.state, L0 + 602_000, A).state.calibration
    // the next session starts from the calibration the wiring stored in $.store
    let s: CoreState = initialState('session-2', cal, config())
    const base = 50_000_000
    let launches = 0
    for (let now = base; now <= base + 400_000; now += 5_000) {
      const t = tick(s, { now, agents: [helper('helper-b', base)], config: config() })
      launches += t.launches.length
      s = t.state
    }
    expect(launches).toBe(1)
  })
  test('a result and a tick at the same instant, exactly at the deadline, give the same outcome in either order', () => {
    const a = launchOne(fresh(), L0, A)
    const resultFirst = measure(a.state, a.id, L0 + 59_000, REUSED)
    const thenTick = tickAt(resultFirst.state, L0 + 60_000, A)
    const tickFirst = tickAt(a.state, L0 + 60_000, A)
    expect(lines([...resultFirst.logs, ...thenTick.logs], 'ping').map(l => [l.outcome, l.reason])).toEqual(
      lines(tickFirst.logs, 'ping').map(l => [l.outcome, l.reason]),
    )
    expect(thenTick.state.backoffMs).toBe(tickFirst.state.backoffMs)
  })
  test("other place: a clock that went back between the launch and the ping's start gives a negative delay; a cold helper must still get no ping", () => {
    const a = launchOne(fresh(), L0, A)
    const f = measure(a.state, a.id, L0 - 3_600_000, REUSED)
    expect(f.state.calibration.delays).toEqual([0])
    // a helper first seen 900 s after its last request: its cache expired at 300 s
    const t = tickAt(initialState('session-2', f.state.calibration), T0 + 900_000, [helper('helper-b', T0)])
    expect(t.launches).toEqual([])
    expect(one(lines(t.logs, 'stop', 'cold')).helper).toBe('helper-b')
  })
})

describe('B-claude-3: one long wait', () => {
  test('harm: the give-up point still ends one long wait (20 reused pings of 6000 reach 1.2 * 100000)', () => {
    let s = fresh()
    let pings = 0
    const stops: string[] = []
    for (let now = T0 + 5_000; now <= T0 + 12_000_000; now += 5_000) {
      const t = tickAt(s, now, A)
      s = t.state
      for (const l of lines(t.logs, 'stop')) stops.push(String(l.reason))
      if (t.launches.length === 1) {
        pings++
        s = measure(s, one(t.launches).id, now + 1_000, REUSED).state
      }
    }
    // 200 minutes of one wait
    expect(stops).toEqual(['exhausted'])
    expect(pings).toBe(20)
  })
  test('harm: a suspended mark still holds until the helper next real request', () => {
    const r = measure(launchOne(fresh(), L0, A).state, 'helper-a@1270000', R0, PARTLY_LARGE)
    expect(r.state.helpers['helper-a']?.mark).toBe('suspended')
    const t1 = tickAt(r.state, R0 + 5_000, A)
    const t2 = tickAt(t1.state, R0 + DUE, A)
    expect(t2.launches).toEqual([])
    // the helper's next request starts a new generation, which gets its ping
    const next = [helper('helper-a', R0 + DUE + 1_000)]
    const t3 = tickAt(t2.state, R0 + DUE + 5_000, next)
    expect(tickAt(t3.state, R0 + 2 * DUE + 1_000, next).launches).toHaveLength(1)
  })
})

describe('B-claude-4: a ping line carries the helper model and cache lifetime', () => {
  test('a ping whose helper left the list', () => {
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 5_000, [])
    const line = one(lines(measure(t.state, a.id, L0 + 6_000, REUSED).logs, 'ping'))
    expect([line.model, line.ttl]).toEqual(['claude-opus-5-5', '5m'])
  })
})

describe('B-claude-5: a row whose lastRequest has no `at` (malformed engine data)', () => {
  test('does not get a ping on every tick', () => {
    const noAt = { id: 'helper-x', status: 'running', kind: 'local_agent', lastRequest: { model: 'claude-opus-5-5', cacheTtl: '5m' } } as unknown as AgentView
    let s = fresh()
    let launches = 0
    for (let i = 0; i < 60; i++) {
      const now = T0 + i * 5_000
      const t = tickAt(s, now, [noAt])
      s = t.state
      for (const l of t.launches) {
        launches++
        // each ping changes nothing of the base, and settles before the next tick
        s = measure(s, l.id, now + 1_000, PARTLY_SMALL).state
      }
    }
    // 60 ticks are 5 minutes: a helper with a real request time gets at most one ping in that time
    expect(launches).toBeLessThanOrEqual(1)
  })
  test('other place: a row with no id gives no launch without a helperId', () => {
    const noId = { status: 'running', kind: 'local_agent', lastRequest: { at: T0, model: 'claude-opus-5-5', cacheTtl: '5m' } } as unknown as AgentView
    const t = tickAt(fresh(), T0 + DUE, [noId])
    for (const l of t.launches) expect(typeof l.helperId).toBe('string')
  })
})


describe('review round 1 remaining cases', () => {
  test('B1 arbitrary ids survive JSON and inherited keys are absent', () => {
    for (const id of ['__proto__', 'constructor', 'toString']) {
      const rows = [helper(id, T0)]
      const a = launchOne(fresh(), L0, rows)
      const s = JSON.parse(JSON.stringify(a.state))
      expect(Object.keys(s.helpers)).toEqual([id])
      expect(measure(s, a.id, R0, REUSED).state.helpers[id]!.spent).toBe(6000)
    }
    for (const id of ['constructor', '__proto__']) {
      expect(pingRefused(fresh(), { id, at: L0, config: config() })).toEqual({ state: fresh(), logs: [] })
      expect(pingSettled(fresh(), { id, result: { ran: false, reason: 'other' }, requestAt: L0, at: L0, config: config() })).toEqual({ state: fresh(), logs: [] })
    }
  })
  test('B2 launch metadata survives supersession and failures carry current spend', () => {
    const a = launchOne(fresh(), L0, A)
    const changed = helper('helper-a', L0 + 1)
    changed.lastRequest!.model = 'other'
    changed.lastRequest!.cacheTtl = '1h'
    const t = tickAt(a.state, L0 + 500, [changed])
    const line = one(lines(measure(t.state, a.id, R0, REUSED).logs, 'ping'))
    expect([line.model, line.ttl, line.spent]).toEqual(['claude-opus-5-5', '5m', undefined])
    expect(one(lines(fail(a.state, a.id, R0).logs, 'ping')).spent).toBe(0)
  })
  test('B3 a ping with no model on its result or its helper uses the default read price', () => {
    const row = helper('helper-a', T0)
    delete row.model
    delete (row.lastRequest as { model?: string }).model
    const a = launchOne(fresh(), L0, [row])
    expect(measure(a.state, a.id, R0, REUSED).state.helpers['helper-a']!.spent).toBe(10950)
  })
})

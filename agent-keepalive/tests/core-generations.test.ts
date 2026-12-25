// docs/design.md, "Generations": the cases, what a new generation resets
// and keeps, and a ping superseded by its helper's next request.
import { describe, expect, test } from 'claude-code/testing'
import { pingSettled } from '../hooks/core'
import type { LogRecord } from '../hooks/core'
import {
  DUE,
  LATEST,
  REUSED,
  REWRITTEN,
  T0,
  calibration,
  config,
  fail,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  near,
  one,
  tickAt,
  wholePing,
} from './core-fixtures'

describe('Generations: no state yet', () => {
  test('a helper seen for the first time gets generation and base at its lastRequest.at', () => {
    const t = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0)])
    const h = t.state.helpers['helper-a']
    expect(h?.id).toBe('helper-a')
    expect(h?.gen).toBe(T0)
    expect(h?.base).toBe(T0)
    expect(h?.spent).toBe(0)
    expect(h?.pings).toBe(0)
    expect(h?.warm).toBe(false)
  })
})

describe('Generations: lastRequest.at equals the current generation', () => {
  test('nothing changes, not even a base a reused ping moved', () => {
    const S = T0 + DUE + 1_000
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], S, REUSED)
    const before = r.state.helpers['helper-a']
    expect(before?.base).toBe(S)
    const t = tickAt(r.state, T0 + DUE + 10_000, [helper('helper-a', T0)])
    expect(t.state.helpers['helper-a']).toEqual(before)
  })
})

describe('Generations: a new real request starts a new generation', () => {
  test('generation and base become the new lastRequest.at; spend, ping count, prefix and warm flag reset', () => {
    const S = T0 + DUE + 1_000
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], S, REUSED)
    const h0 = r.state.helpers['helper-a']
    expect(h0?.spent).toBeGreaterThan(0)
    expect(h0?.pings).toBe(1)
    expect(h0?.prefix).toBe(100_000)
    expect(h0?.warm).toBe(true)
    const T1 = T0 + DUE + 10_000
    const t = tickAt(r.state, T0 + DUE + 10_000, [helper('helper-a', T1)])
    const h = t.state.helpers['helper-a']
    expect(h?.gen).toBe(T1)
    expect(h?.base).toBe(T1)
    expect(h?.spent).toBe(0)
    expect(h?.pings).toBe(0)
    expect(h?.prefix).toBeUndefined()
    expect(h?.warm).toBe(false)
  })
  test("the generation's mark and logged reasons reset: a cold generation, then a new one that goes cold logs again", () => {
    const t1 = tickAt(fresh(), T0 + LATEST + 1, [helper('helper-a', T0)])
    expect(t1.state.helpers['helper-a']?.mark).toBe('cold')
    expect(one(lines(t1.logs, 'stop', 'cold')).gen).toBe(T0)
    const T1 = T0 + LATEST + 2_000
    const t2 = tickAt(t1.state, T0 + LATEST + 6_001, [helper('helper-a', T1)])
    expect(t2.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(t2.logs).toEqual([])
    const t3 = tickAt(t2.state, T1 + LATEST + 1, [helper('helper-a', T1)])
    expect(one(lines(t3.logs, 'stop', 'cold')).gen).toBe(T1)
  })
  test('a suspended mark resets with the generation', () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const m = measure(a.state, a.id, T0 + DUE + 1_000, REWRITTEN)
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
    const T1 = T0 + DUE + 5_000
    const t = tickAt(m.state, T0 + DUE + 10_000, [helper('helper-a', T1)])
    expect(t.state.helpers['helper-a']?.mark).toBeUndefined()
  })
})

describe('Generations: a helper that comes back while its ping runs (superseded)', () => {
  // helper-a's ping launches at T0 + DUE; the helper's own next request starts at T1.
  const T1 = T0 + DUE + 3_000

  test("the ping's result changes no helper state, and its line says superseded", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    expect(t.state.helpers['helper-a']?.gen).toBe(T1)
    const before = t.state.helpers['helper-a']
    const m = measure(t.state, a.id, T0 + DUE + 6_000, REUSED)
    expect(m.state.helpers['helper-a']).toEqual(before)
    const line = one(lines(m.logs, 'ping'))
    expect(line.superseded).toBe(true)
    expect(line.outcome).toBe('reused')
    // a superseded ping's cost is logged, and added to nothing
    near(line.cost, 6_000)
    expect(m.state.helpers['helper-a']?.spent).toBe(0)
  })
  test("a superseded rewritten ping does not suspend the new generation", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const m = measure(t.state, a.id, T0 + DUE + 6_000, REWRITTEN)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.base).toBe(T1)
    expect(lines(m.logs, 'stop')).toEqual([])
  })
  test("a superseded ping's delay still feeds calibration", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const m = measure(t.state, a.id, T0 + DUE + 6_000, REUSED)
    expect(m.state.calibration.delays).toEqual([6_000])
  })
  test('a superseded confirmed miss still moves the ping time', () => {
    // a measured delay of 10000 and no lateness: latest = base + 285000
    const cal = calibration({ delays: [10_000], lateness: [0] })
    const U1 = T0 + LATEST + 3_000
    const a = launchOne(fresh(cal), T0 + LATEST, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + LATEST + 5_000, [helper('helper-a', U1)])
    // its start is later than base + ttlMs - lateToleranceMs = T0 + 295000
    const m = measure(t.state, a.id, T0 + 296_000, REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(255_000)
    const cal1 = one(lines(m.logs, 'calibrate', 'miss'))
    expect(cal1.fromMs).toBe(270_000)
    expect(cal1.pingAfterMs).toBe(255_000)
    // and changes no helper state
    expect(m.state.helpers['helper-a']?.base).toBe(U1)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test("a superseded ping that failed starts the back-off, changes no helper state, and its line says so", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const f = fail(t.state, a.id, T0 + DUE + 6_000)
    const line = one(lines(f.logs, 'ping'))
    expect([line.outcome, line.reason, line.superseded, line.gen, 'spent' in line]).toEqual(['failed', 'api-error', true, T0, false])
    expect(f.state.helpers['helper-a']).toEqual(t.state.helpers['helper-a'])
    expect([f.state.backoffMs, f.state.backoffUntil]).toEqual([30_000, T0 + DUE + 36_000])
  })
  test("a superseded ping's failure at its deadline still starts the back-off, and its line says so", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const d = tickAt(t.state, T0 + DUE + 65_000, [helper('helper-a', T1)])
    expect(d.state.pings).toEqual({})
    const line = one(lines(d.logs, 'ping'))
    expect(line.outcome).toBe('failed')
    expect(line.reason).toBe('deadline')
    expect(line.superseded).toBe(true)
    expect(d.state.backoffMs).toBe(30_000)
  })
  test('the line of a ping whose helper left the list says neither superseded nor a spend', () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [])
    const line = one(lines(measure(t.state, a.id, T0 + DUE + 6_000, REUSED).logs, 'ping'))
    expect(['superseded' in line, 'spent' in line]).toEqual([false, false])
  })
  // the third is a confirmed miss: its start is later than base + ttlMs - lateToleranceMs = 1295000
  for (const [name, u, late] of [['reused', REUSED, false], ['rewritten', REWRITTEN, false], ['late rewritten', REWRITTEN, true]] as const) {
    test(`a superseded ${name} result leaves the helper's state as it was`, () => {
      const [launchAt, gen, now, requestAt] = late ? [1_285_000, 1_288_000, 1_290_000, 1_295_001] : [1_270_000, 1_273_000, 1_275_000, 1_271_000]
      const cal = late ? calibration({ delays: [10_000], lateness: [0] }) : calibration()
      const a = launchOne(fresh(cal), launchAt, [helper('helper-a', 1_000_000)])
      const t = tickAt(a.state, now, [helper('helper-a', gen)])
      const r = pingSettled(t.state, { id: a.id, result: { ran: true, usage: u }, requestAt, at: late ? 1_296_000 : 1_276_000, config: config() })
      expect(one(lines(r.logs, 'ping')).superseded).toBe(true)
      expect(r.state.helpers['helper-a']).toEqual(t.state.helpers['helper-a'])
      expect(r.state.calibration.pingAfterMs).toBe(late ? 255_000 : 270_000)
    })
  }
  test('control: a ping that is not superseded logs no superseded flag', () => {
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], T0 + DUE + 1_000, REUSED)
    const line: LogRecord = one(lines(r.logs, 'ping'))
    expect(line.superseded).toBeUndefined()
  })
})

// docs/design.md, "Generations": the four cases, what a new generation resets
// and keeps, and a ping superseded by its helper's next real request.
import { describe, expect, test } from 'claude-code/testing'
import { launchFailed, stepFinished, stepStarted } from '../hooks/core'
import type { LogRecord } from '../hooks/core'
import {
  DUE,
  LATEST,
  REUSED,
  REWRITTEN,
  T0,
  calibration,
  config,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  near,
  one,
  pingRow,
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
    expect(h?.launchFailures).toBe(0)
  })
})

describe('Generations: lastRequest.at equals the current generation', () => {
  test('nothing changes, not even a base a reused ping moved', () => {
    const S = T0 + DUE + 1_000
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1', S, REUSED)
    const before = r.state.helpers['helper-a']
    expect(before?.base).toBe(S)
    const t = tickAt(r.state, T0 + DUE + 10_000, [helper('helper-a', T0)])
    expect(t.state.helpers['helper-a']).toEqual(before)
  })
})

describe("Generations: lastRequest.at equals one of this plugin's ping rows of this helper", () => {
  test('the engine reported the ping request as the helper request: no new generation', () => {
    const R = T0 + DUE + 1_000
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R })
    const t = tickAt(s.state, T0 + DUE + 5_000, [helper('helper-a', R), pingRow('ping-1', 'helper-a', R)])
    expect(t.state.helpers['helper-a']?.gen).toBe(T0)
    expect(t.state.helpers['helper-a']?.base).toBe(T0)
    // the ping is not superseded: its result is the generation's
    const f = stepFinished(t.state, { pingId: 'ping-1', index: 0, at: R + 1_000, usage: REUSED, serverToolUses: 0, config: config() })
    const line = one(lines(f.logs, 'ping'))
    expect(line.superseded).toBeUndefined()
    expect(f.state.helpers['helper-a']?.base).toBe(R)
    expect(f.state.helpers['helper-a']?.warm).toBe(true)
  })
  test('a ping row of another helper does not count: a new generation starts', () => {
    const R = T0 + DUE - 1_000
    const t1 = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0), helper('helper-b', T0)])
    const t2 = tickAt(t1.state, T0 + DUE, [helper('helper-a', R), helper('helper-b', T0), pingRow('ping-7', 'helper-b', R)])
    expect(t2.state.helpers['helper-a']?.gen).toBe(R)
    expect(t2.state.helpers['helper-a']?.base).toBe(R)
  })
  test('control: the same list with the ping row under this helper keeps the generation', () => {
    const R = T0 + DUE - 1_000
    const t1 = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0), helper('helper-b', T0)])
    const t2 = tickAt(t1.state, T0 + DUE, [helper('helper-a', R), helper('helper-b', T0), pingRow('ping-7', 'helper-a', R)])
    expect(t2.state.helpers['helper-a']?.gen).toBe(T0)
  })
})

describe('Generations: a new real request starts a new generation', () => {
  test('generation and base become the new lastRequest.at; spend, ping count, prefix and warm flag reset', () => {
    const S = T0 + DUE + 1_000
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1', S, REUSED)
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
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const m = measure(a.state, 'ping-1', T0 + DUE + 1_000, REWRITTEN)
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
    const T1 = T0 + DUE + 5_000
    const t = tickAt(m.state, T0 + DUE + 10_000, [helper('helper-a', T1)])
    expect(t.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test('the count of launch failures stays', () => {
    const cfg = config()
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)], cfg)
    const f = launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-error', at: T0 + DUE, config: cfg })
    const T1 = T0 + DUE + 5_000
    const t2 = tickAt(f.state, T0 + DUE + 10_000, [helper('helper-a', T1)], cfg)
    expect(t2.state.helpers['helper-a']?.gen).toBe(T1)
    expect(t2.state.helpers['helper-a']?.launchFailures).toBe(1)
  })
  test('a permanent mark stays', () => {
    const cfg = config()
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: T0 + DUE + 1_000 })
    const f = stepFinished(s.state, { pingId: 'ping-1', index: 0, at: T0 + DUE + 2_000, usage: REUSED, serverToolUses: 1, config: cfg })
    const T1 = T0 + DUE + 5_000
    const t = tickAt(f.state, T0 + DUE + 10_000, [helper('helper-a', T1)], cfg)
    expect(t.state.helpers['helper-a']?.gen).toBe(T1)
    expect(t.state.helpers['helper-a']?.permanent).toBe('server-tools')
  })
})

describe('Generations: a helper that comes back while its ping runs (superseded)', () => {
  // helper-a's ping launches at T0 + DUE; the helper's own next request starts at T1.
  const T1 = T0 + DUE + 3_000

  test("the ping's result changes no helper state, and its line says superseded", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    expect(t.state.helpers['helper-a']?.gen).toBe(T1)
    const before = t.state.helpers['helper-a']
    const m = measure(t.state, 'ping-1', T0 + DUE + 6_000, REUSED)
    expect(m.state.helpers['helper-a']).toEqual(before)
    const line = one(lines(m.logs, 'ping'))
    expect(line.superseded).toBe(true)
    expect(line.outcome).toBe('reused')
    // a superseded ping's cost is logged, and added to nothing
    near(line.cost, 6_000)
    expect(m.state.helpers['helper-a']?.spent).toBe(0)
  })
  test("a superseded rewritten ping does not suspend the new generation", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const m = measure(t.state, 'ping-1', T0 + DUE + 6_000, REWRITTEN)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.base).toBe(T1)
    expect(lines(m.logs, 'stop')).toEqual([])
  })
  test("a superseded ping's delay still feeds calibration", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const m = measure(t.state, 'ping-1', T0 + DUE + 6_000, REUSED)
    expect(m.state.calibration.delays).toEqual([6_000])
  })
  test('a superseded confirmed miss still moves the ping time', () => {
    // a measured delay of 10000 and no lateness: latest = base + 285000
    const cal = calibration({ delays: [10_000], lateness: [0] })
    const U1 = T0 + LATEST + 3_000
    const a = launchOne(fresh(cal), T0 + LATEST, [helper('helper-a', T0)], 'ping-1')
    const t = tickAt(a.state, T0 + LATEST + 5_000, [helper('helper-a', U1)])
    // first step later than base + ttlMs - lateToleranceMs = T0 + 295000
    const m = measure(t.state, 'ping-1', T0 + 296_000, REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(255_000)
    const cal1 = one(lines(m.logs, 'calibrate', 'miss'))
    expect(cal1.fromMs).toBe(270_000)
    expect(cal1.pingAfterMs).toBe(255_000)
    // and changes no helper state
    expect(m.state.helpers['helper-a']?.base).toBe(U1)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test("a superseded ping's failure at its deadline still starts the back-off, and its line says so", () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T1)])
    const d = tickAt(t.state, T0 + DUE + 65_000, [helper('helper-a', T1)])
    expect(d.stops).toEqual(['ping-1'])
    const line = one(lines(d.logs, 'ping'))
    expect(line.outcome).toBe('failed')
    expect(line.reason).toBe('deadline')
    expect(line.superseded).toBe(true)
    expect(d.state.backoffMs).toBe(30_000)
  })
  test('control: a ping that is not superseded logs no superseded flag', () => {
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1', T0 + DUE + 1_000, REUSED)
    const line: LogRecord = one(lines(r.logs, 'ping'))
    expect(line.superseded).toBeUndefined()
  })
})

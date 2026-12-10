import { describe, expect, test } from 'claude-code/testing'
import { initialState, launchFailed, launched, stepFinished, stepStarted, tick } from '../hooks/core'
import type { AgentView, Config, CoreState } from '../hooks/core'
import {
  DUE,
  PARTLY_LARGE,
  REUSED,
  T0,
  UNCACHED,
  config,
  end,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  one,
  pingRow,
  tickAt,
} from './core-fixtures'

const A = [helper('helper-a', T0)]
const L0 = T0 + DUE
const R0 = L0 + 1_000

const launchedAs = (s: CoreState, key: string, pingId: string, at: number, cfg: Config = config()): CoreState =>
  launched(s, { key, pingId, at, config: cfg }).state

describe('B-claude-1: a first-step result that comes after the deadline (a clock jump), before the tick', () => {
  // the machine sleeps 10 minutes between the fork's spawn (tick at L0) and its first step; the
  // step and its result reach the core before the first tick after the wake.
  const late = () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: L0 + 600_000 })
    return stepFinished(s.state, { pingId: 'ping-1', index: 0, at: L0 + 601_000, usage: REUSED, serverToolUses: 0, config: config() })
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
      const t = tick(s, { now, agents: [helper('helper-b', base)], depthLimit: 5, config: config() })
      launches += t.launches.length
      s = t.state
    }
    expect(launches).toBe(1)
  })
  test('a result and a tick at the same instant, exactly at the deadline, give the same outcome in either order', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: L0 + 59_000 }).state
    const resultFirst = stepFinished(s, { pingId: 'ping-1', index: 0, at: L0 + 60_000, usage: REUSED, serverToolUses: 0, config: config() })
    const thenTick = tickAt(resultFirst.state, L0 + 60_000, A)
    const tickFirst = tickAt(s, L0 + 60_000, A)
    expect(lines([...resultFirst.logs, ...thenTick.logs], 'ping').map(l => [l.outcome, l.reason])).toEqual(
      lines(tickFirst.logs, 'ping').map(l => [l.outcome, l.reason]),
    )
    expect(thenTick.state.backoffMs).toBe(tickFirst.state.backoffMs)
  })
  test('other place: a clock that went back between launch and first step gives a negative delay; a cold helper must still get no ping', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: L0 - 3_600_000 })
    const f = stepFinished(s.state, { pingId: 'ping-1', index: 0, at: L0 - 3_599_000, usage: REUSED, serverToolUses: 0, config: config() })
    // a helper first seen 900 s after its last request: its cache expired at 300 s
    const t = tickAt(initialState('session-2', f.state.calibration), T0 + 900_000, [helper('helper-b', T0)])
    expect(t.launches).toEqual([])
    expect(one(lines(t.logs, 'stop', 'cold')).helper).toBe('helper-b')
  })
})

describe('B-claude-2: unforkable only after launch failures in a row', () => {
  const cfg = config()
  const T1 = T0 + 1_000_000
  const T2 = T0 + 2_000_000
  const T3 = T0 + 3_000_000
  const failAt = (s: CoreState, gen: number) => {
    const t = tickAt(s, gen + DUE, [helper('helper-a', gen)], cfg)
    return launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-error', at: gen + DUE, config: cfg }).state
  }
  test('a failed launch, a launch that succeeds (its ping uncached), a failed launch: not unforkable', () => {
    let s = failAt(fresh(), T0)
    const a = launchOne(s, T1 + DUE, [helper('helper-a', T1)], 'ping-2', cfg)
    s = end(measure(a.state, 'ping-2', T1 + DUE + 1_000, UNCACHED, cfg).state, 'ping-2', T1 + DUE + 2_000, cfg).state
    s = failAt(s, T2)
    expect(s.helpers['helper-a']?.permanent).toBeUndefined()
    expect(tickAt(s, T3 + DUE, [helper('helper-a', T3)], cfg).launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('a failed launch, a launch that succeeds and reaches its deadline, a failed launch: not unforkable', () => {
    let s = failAt(fresh(), T0)
    const a = launchOne(s, T1 + DUE, [helper('helper-a', T1)], 'ping-2', cfg)
    s = tickAt(a.state, T1 + DUE + 65_000, [helper('helper-a', T1)], cfg).state
    s = failAt(s, T2)
    expect(s.helpers['helper-a']?.permanent).toBeUndefined()
  })
})

describe("B-claude-3: a ping's own request, reported as the helper's lastRequest, after the ping row left the list", () => {
  test('no new generation: the spend, the warm flag and the ping count stay', () => {
    const r = end(measure(launchOne(fresh(), L0, A, 'ping-1').state, 'ping-1', R0, REUSED).state, 'ping-1', R0 + 2_000)
    // with the ping row in the list, the core keeps the generation
    const withRow = tickAt(r.state, R0 + 5_000, [helper('helper-a', R0), pingRow('ping-1', 'helper-a', R0)])
    expect(withRow.state.helpers['helper-a']?.gen).toBe(T0)
    // the ping row has left the list; the helper row still shows the ping's request
    const gone = tickAt(withRow.state, R0 + 10_000, [helper('helper-a', R0)])
    expect(gone.state.helpers['helper-a']?.gen).toBe(T0)
    expect(gone.state.helpers['helper-a']?.spent).toBe(6_000)
    expect(gone.state.helpers['helper-a']?.warm).toBe(true)
  })
  test('harm: the give-up point still ends one long wait (20 reused pings of 6000 reach 1.2 * 100000)', () => {
    const cfg = config()
    let s = fresh()
    let rowAt = T0
    let pings = 0
    const stops: string[] = []
    for (let now = T0 + 5_000; now <= T0 + 12_000_000; now += 5_000) {
      const t = tickAt(s, now, [helper('helper-a', rowAt)], cfg)
      s = t.state
      for (const l of lines(t.logs, 'stop')) stops.push(String(l.reason))
      if (t.launches.length === 1) {
        const id = `ping-${++pings}`
        s = launchedAs(s, one(t.launches).key, id, now, cfg)
        s = measure(s, id, now + 1_000, REUSED, cfg).state
        s = end(s, id, now + 2_000, cfg).state
        // the engine shows the ping's request as the helper's; the ping row is gone by the next tick
        rowAt = now + 1_000
      }
    }
    // 200 minutes of one wait: the control (the row keeps the helper's own request) stops at 20 pings
    expect(stops).toEqual(['exhausted'])
    expect(pings).toBe(20)
  })
  test('harm: a suspended mark still holds until the helper next real request', () => {
    const r = end(measure(launchOne(fresh(), L0, A, 'ping-1').state, 'ping-1', R0, PARTLY_LARGE).state, 'ping-1', R0 + 2_000)
    expect(r.state.helpers['helper-a']?.mark).toBe('suspended')
    const t1 = tickAt(r.state, R0 + 5_000, [helper('helper-a', R0)])
    const t2 = tickAt(t1.state, R0 + DUE, [helper('helper-a', R0)])
    expect(t2.launches).toEqual([])
  })
})

describe('B-claude-4: a ping line carries the helper model and cache lifetime', () => {
  test('a ping whose helper left the list', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 5_000, [])
    const line = one(lines(measure(t.state, 'ping-1', L0 + 6_000, REUSED).logs, 'ping'))
    expect([line.model, line.ttl]).toEqual(['claude-opus-5-5', '5m'])
  })
})

describe('B-claude-5: a row whose lastRequest has no `at` (malformed engine data)', () => {
  test('does not get a ping on every tick', () => {
    const noAt = { id: 'helper-x', status: 'running', kind: 'local_agent', own: false, lastRequest: { model: 'claude-opus-5-5', cacheTtl: '5m' } } as unknown as AgentView
    let s = fresh()
    let launches = 0
    for (let i = 0; i < 60; i++) {
      const now = T0 + i * 5_000
      const t = tickAt(s, now, [noAt])
      s = t.state
      for (const l of t.launches) {
        launches++
        // each ping runs its one step (the engine gave no usage) and ends before the next tick
        const id = `p-${i}`
        s = launchedAs(s, l.key, id, now)
        s = measure(s, id, now + 1_000, null).state
        s = end(s, id, now + 2_000).state
      }
    }
    // 60 ticks are 5 minutes: a helper with a real request time gets at most one ping in that time
    expect(launches).toBeLessThanOrEqual(1)
  })
  test('other place: a row with no id gives no launch without a helperId', () => {
    const noId = { status: 'running', kind: 'local_agent', own: false, lastRequest: { at: T0, model: 'claude-opus-5-5', cacheTtl: '5m' } } as unknown as AgentView
    const t = tickAt(fresh(), T0 + DUE, [noId])
    for (const l of t.launches) expect(typeof l.helperId).toBe('string')
  })
})


describe('review round 1 remaining cases', () => {
  test('B1 arbitrary ids survive JSON and inherited keys are absent', () => {
    for (const id of ['__proto__', 'constructor', 'toString']) {
      const rows = [helper(id, T0)]
      const a = launchOne(fresh(), L0, rows, 'p')
      const s = JSON.parse(JSON.stringify(a.state))
      expect(Object.keys(s.helpers)).toEqual([id])
      expect(measure(s, 'p', R0, REUSED).state.helpers[id]!.spent).toBe(6000)
      expect(tickAt(fresh(), L0, [helper(id, T0), pingRow('p', id, T0)], config(), 1).launches).toEqual([])
    }
    expect(launched(fresh(), {key:'constructor', pingId:'p', at:L0, config:config()}).state).toEqual(fresh())
    expect(launchFailed(fresh(), {key:'__proto__', reason:'launch-error', at:L0, config:config()}).logs).toEqual([])
  })
  test('B2 launch metadata survives supersession and failures carry current spend', () => {
    const a = launchOne(fresh(), L0, A, 'p')
    const changed = helper('helper-a', L0 + 1)
    changed.lastRequest!.model = 'other'
    changed.lastRequest!.cacheTtl = '1h'
    const t = tickAt(a.state, L0 + 500, [changed])
    const line = one(lines(measure(t.state, 'p', R0, REUSED).logs, 'ping'))
    expect([line.model, line.ttl, line.spent]).toEqual(['claude-opus-5-5', '5m', undefined])
    const fail = launchFailed(a.state, {key:one(Object.values(a.state.pings)).key, reason:'launch-error', at:R0, config:config()})
    expect(one(lines(fail.logs, 'ping')).spent).toBe(0)
  })
  test('B3 missing usage model uses default read price', () => {
    const usage = {...REUSED, model: undefined} as unknown as typeof REUSED
    expect(measure(launchOne(fresh(), L0, A, 'p').state, 'p', R0, usage).state.helpers['helper-a']!.spent).toBe(10950)
  })
  test('C1-core maps lost spawn answer, does not read the row usage, and the held result measures only once', () => {
    const t = tickAt(fresh(), L0, A)
    // the row started after the launch; its cumulative usage is not read (design: a ping's result is
    // read only from its own step records)
    const row = {...pingRow('recovered', 'helper-a', R0), startTime: L0 + 500, usage: [REUSED, REUSED]}
    const r = tickAt(JSON.parse(JSON.stringify(t.state)), R0 + 1000, [...A, row])
    expect(r.state.pings[one(t.launches).key]!.pingId).toBe('recovered')
    expect(r.state.helpers['helper-a']!.spent).toBe(0)
    expect(lines(r.logs, 'ping')).toEqual([])
    expect(launched(r.state, {key:one(t.launches).key,pingId:'wrong',at:R0,config:config()}).state.pings[one(t.launches).key]!.pingId).toBe('recovered')
    // the held step result, delivered after the mapping, measures the ping
    const held = measure(r.state, 'recovered', R0, REUSED)
    expect(held.state.helpers['helper-a']!.spent).toBe(6000)
    expect(one(lines(held.logs, 'ping')).read).toBe(99000)
    expect(stepFinished(held.state, {pingId:'recovered',index:0,at:R0+2000,usage:REUSED,serverToolUses:0,config:config()}).logs).toEqual([])
  })
  test('C4-core admits index zero once even before result and after reload', () => {
    const a = launchOne(fresh(), L0, A, 'p')
    const first = stepStarted(a.state, {pingId:'p',index:0,at:R0})
    expect(first.answer).toBe('pass')
    expect(stepStarted(JSON.parse(JSON.stringify(first.state)), {pingId:'p',index:0,at:R0+1}).answer).toBe('end')
    expect(stepStarted(stepFinished(first.state,{pingId:'p',index:0,at:R0+1,usage:REUSED,serverToolUses:0,config:config()}).state, {pingId:'p',index:0,at:R0+2}).answer).toBe('end')
  })
})

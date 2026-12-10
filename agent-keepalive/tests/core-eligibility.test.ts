// docs/design.md, "Eligibility" (rules 1 to 5, which are silent and which log
// a stop line, ended, missing and idle helpers) and "The frozen interface"
// (initialState).
import { describe, expect, test } from 'claude-code/testing'
import { initialState, launchFailed, stepFinished, stepStarted } from '../hooks/core'
import type { AgentStatus, LogRecord } from '../hooks/core'
import {
  DUE,
  LATEST,
  REUSED,
  SESSION,
  T0,
  calibration,
  config,
  fresh,
  helper,
  launchOne,
  lines,
  one,
  pingRow,
  tickAt,
  wholePing,
} from './core-fixtures'

describe('The frozen interface: initialState', () => {
  test('a new state holds the session id, no helpers and no pings', () => {
    const s = initialState(SESSION)
    expect(s.v).toBe(1)
    expect(s.session).toBe(SESSION)
    expect(s.helpers).toEqual({})
    expect(s.pings).toEqual({})
    expect(s.backoffMs).toBe(0)
  })
  test('with no calibration given, calibration starts at pingAfterStartMs with no samples', () => {
    expect(initialState(SESSION).calibration).toEqual({ pingAfterMs: 270_000, delays: [], lateness: [] })
  })
  test("the start calibration follows the config's pingAfterStartMs", () => {
    const s = initialState(SESSION, undefined, config({ pingAfterStartMs: 200_000 }))
    expect(s.calibration).toEqual({ pingAfterMs: 200_000, delays: [], lateness: [] })
  })
  test('a calibration given is the one the state starts with', () => {
    const cal = calibration({ pingAfterMs: 240_000, delays: [3_000, 4_000], lateness: [0, 1_000] })
    expect(initialState(SESSION, cal).calibration).toEqual({ pingAfterMs: 240_000, delays: [3_000, 4_000], lateness: [0, 1_000] })
  })
})

describe('Eligibility rule 1: status running or waiting', () => {
  test('a running helper gets its due ping', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0, { status: 'running' })])
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('a waiting helper gets its due ping', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0, { status: 'waiting' })])
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  for (const status of ['pending', 'idle'] as const) {
    test(`a ${status} helper gets no ping, and nothing is logged (silent)`, () => {
      const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0, { status })])
      expect(t.launches).toEqual([])
      expect(t.logs).toEqual([])
    })
    test(`a ${status} helper past its latest time logs no cold stop (silent)`, () => {
      const t = tickAt(fresh(), T0 + LATEST + 1, [helper('helper-a', T0, { status })])
      expect(t.launches).toEqual([])
      expect(t.logs).toEqual([])
    })
  }
})

describe('Eligibility rule 2: a lastRequest with cacheTtl 5m', () => {
  test('a helper with no lastRequest gets no ping, silently', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', null)])
    expect(t.launches).toEqual([])
    expect(t.logs).toEqual([])
  })
  test('a helper whose lastRequest has no cacheTtl gets no ping, silently', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0, { ttl: null })])
    expect(t.launches).toEqual([])
    expect(t.logs).toEqual([])
  })
  test('a helper whose lastRequest wrote the one-hour cache gets no ping, silently', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0, { ttl: '1h' })])
    expect(t.launches).toEqual([])
    expect(t.logs).toEqual([])
  })
  test('the same helper past its latest time with cacheTtl 1h logs no cold stop', () => {
    const t = tickAt(fresh(), T0 + LATEST + 1, [helper('helper-a', T0, { ttl: '1h' })])
    expect(t.logs).toEqual([])
  })
})

describe("Eligibility rule 3: not one of this plugin's pings", () => {
  test('an own row gets no ping, silently', () => {
    const t = tickAt(fresh(), T0 + DUE, [pingRow('ping-9', 'helper-z', T0)])
    expect(t.launches).toEqual([])
    expect(t.logs).toEqual([])
  })
})

describe('Eligibility rule 4: below the nesting limit', () => {
  test('a helper with no parentId has depth 1: at depthLimit 1 it gets no ping', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)], config(), 1)
    expect(t.launches).toEqual([])
  })
  test('a helper with no parentId gets its ping at depthLimit 2', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)], config(), 2)
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('depth counts the ancestors along parentId in the list', () => {
    const agents = [
      helper('helper-a', null),
      helper('helper-b', T0, { parentId: 'helper-a' }),
      helper('helper-c', T0, { parentId: 'helper-b' }),
    ]
    // depths: a 1, b 2, c 3
    const at3 = tickAt(fresh(), T0 + DUE, agents, config(), 3)
    expect(at3.launches.map(l => l.helperId)).toEqual(['helper-b'])
    const at4 = tickAt(fresh(), T0 + DUE, agents, config(), 4)
    expect(at4.launches.map(l => l.helperId)).toEqual(['helper-b', 'helper-c'])
  })
  test('a helper at the limit logs one depth stop line per generation', () => {
    const cfg = config()
    const logs: LogRecord[] = []
    let s = fresh()
    for (const now of [T0 + 1_000, T0 + DUE, T0 + DUE + 5_000, T0 + LATEST + 1]) {
      const t = tickAt(s, now, [helper('helper-a', T0)], cfg, 1)
      expect(t.launches).toEqual([])
      logs.push(...t.logs)
      s = t.state
    }
    const stop = one(lines(logs, 'stop', 'depth'))
    expect(stop.helper).toBe('helper-a')
    expect(stop.gen).toBe(T0)
    // the ping time is for eligible helpers: no cold line
    expect(logs).toHaveLength(1)
    // a new generation logs it again, once
    const T1 = T0 + 400_000
    const more: LogRecord[] = []
    for (const now of [T1 + 1_000, T1 + DUE]) {
      const t = tickAt(s, now, [helper('helper-a', T1)], cfg, 1)
      more.push(...t.logs)
      s = t.state
    }
    expect(one(lines(more, 'stop', 'depth')).gen).toBe(T1)
  })
})

describe('Eligibility rule 5: no permanent mark', () => {
  test('server-tools: after a ping ran a server-side tool, the helper gets no ping, with one stop line per generation', () => {
    const cfg = config()
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)], 'ping-1')
    const s1 = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: T0 + DUE + 1_000 })
    const f = stepFinished(s1.state, { pingId: 'ping-1', index: 0, at: T0 + DUE + 2_000, usage: REUSED, serverToolUses: 1, config: cfg })
    expect(f.state.helpers['helper-a']?.permanent).toBe('server-tools')
    let s = f.state
    const T1 = T0 + 400_000
    const logs: LogRecord[] = []
    for (const now of [T1 + 1_000, T1 + DUE, T1 + DUE + 5_000]) {
      const t = tickAt(s, now, [helper('helper-a', T1)], cfg)
      expect(t.launches).toEqual([])
      logs.push(...t.logs)
      s = t.state
    }
    const stop = one(lines(logs, 'stop', 'server-tools'))
    expect(stop.helper).toBe('helper-a')
    expect(stop.gen).toBe(T1)
  })
  test('unforkable: after maxLaunchFailures launch failures in a row, the helper gets no ping, with one stop line per generation', () => {
    const cfg = config()
    const T1 = T0 + 1_000_000
    const T2 = T0 + 3_000_000
    // first failure
    let t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)], cfg)
    let f = launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-error', at: T0 + DUE, config: cfg })
    expect(f.state.helpers['helper-a']?.launchFailures).toBe(1)
    expect(f.state.helpers['helper-a']?.permanent).toBeUndefined()
    // second failure, a later generation, after the back-off
    t = tickAt(f.state, T1 + DUE, [helper('helper-a', T1)], cfg)
    f = launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-denied', at: T1 + DUE, config: cfg })
    expect(f.state.helpers['helper-a']?.launchFailures).toBe(2)
    // a later generation gets no ping, and one unforkable stop line
    let s = f.state
    const logs: LogRecord[] = []
    for (const now of [T2 + 1_000, T2 + DUE, T2 + DUE + 5_000]) {
      const u = tickAt(s, now, [helper('helper-a', T2)], cfg)
      expect(u.launches).toEqual([])
      logs.push(...u.logs)
      s = u.state
    }
    expect(one(lines(logs, 'stop', 'unforkable')).gen).toBe(T2)
    expect(s.helpers['helper-a']?.permanent).toBe('unforkable')
  })
  test('a reused ping resets the count of launch failures', () => {
    const cfg = config()
    const T1 = T0 + 1_000_000
    const T2 = T0 + 3_000_000
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)], cfg)
    const f = launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-error', at: T0 + DUE, config: cfg })
    expect(f.state.helpers['helper-a']?.launchFailures).toBe(1)
    const r = wholePing(f.state, T1 + DUE, [helper('helper-a', T1)], 'ping-2', T1 + DUE + 1_000, REUSED, cfg)
    expect(r.state.helpers['helper-a']?.launchFailures).toBe(0)
    // one more failure is the first in a row again: no mark
    const t2 = tickAt(r.state, T2 + DUE, [helper('helper-a', T2)], cfg)
    const f2 = launchFailed(t2.state, { key: one(t2.launches).key, reason: 'launch-error', at: T2 + DUE, config: cfg })
    expect(f2.state.helpers['helper-a']?.launchFailures).toBe(1)
    const T3 = T0 + 5_000_000
    const t3 = tickAt(f2.state, T3 + DUE, [helper('helper-a', T3)], cfg)
    expect(t3.launches.map(l => l.helperId)).toEqual(['helper-a'])
    expect(t3.state.helpers['helper-a']?.permanent).toBeUndefined()
  })
  test('maxLaunchFailures comes from the config', () => {
    const cfg = config({ maxLaunchFailures: 1 })
    const t = tickAt(fresh(undefined, cfg), T0 + DUE, [helper('helper-a', T0)], cfg)
    const f = launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-error', at: T0 + DUE, config: cfg })
    const T1 = T0 + 1_000_000
    const t1 = tickAt(f.state, T1 + DUE, [helper('helper-a', T1)], cfg)
    expect(t1.launches).toEqual([])
    expect(t1.state.helpers['helper-a']?.permanent).toBe('unforkable')
    expect(one(lines(t1.logs, 'stop', 'unforkable')).gen).toBe(T1)
  })
})

describe('Eligibility: ended, missing and idle helpers', () => {
  for (const status of ['completed', 'failed', 'killed'] as const satisfies readonly AgentStatus[]) {
    test(`a ${status} helper has its state dropped`, () => {
      const t1 = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0)])
      expect(t1.state.helpers['helper-a']).toBeDefined()
      const t2 = tickAt(t1.state, T0 + 6_000, [helper('helper-a', T0, { status })])
      expect(t2.state.helpers['helper-a']).toBeUndefined()
    })
  }
  test('a helper gone from the list has its state dropped', () => {
    const t1 = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0), helper('helper-b', T0)])
    const t2 = tickAt(t1.state, T0 + 6_000, [helper('helper-b', T0)])
    expect(t2.state.helpers['helper-a']).toBeUndefined()
    expect(t2.state.helpers['helper-b']).toBeDefined()
  })
  test('an idle helper keeps its state, and gets no ping', () => {
    const t1 = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0)])
    const t2 = tickAt(t1.state, T0 + 6_000, [helper('helper-a', T0, { status: 'idle' })])
    expect(t2.state.helpers['helper-a']).toBeDefined()
    expect(t2.state.helpers['helper-a']?.gen).toBe(T0)
    const t3 = tickAt(t2.state, T0 + DUE, [helper('helper-a', T0, { status: 'idle' })])
    expect(t3.launches).toEqual([])
    expect(t3.state.helpers['helper-a']?.gen).toBe(T0)
  })
  test('an idle helper that runs again resumes its generation', () => {
    const t1 = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0)])
    const t2 = tickAt(t1.state, T0 + 6_000, [helper('helper-a', T0, { status: 'idle' })])
    const t3 = tickAt(t2.state, T0 + DUE, [helper('helper-a', T0, { status: 'waiting' })])
    expect(t3.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
})

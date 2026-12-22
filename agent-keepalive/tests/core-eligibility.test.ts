// docs/design.md, "Eligibility" (rules 1 and 2, which are silent; ended,
// missing and idle helpers; rule 3 is in the core-unshared tests) and "The frozen interface"
// (initialState).
import { describe, expect, test } from 'claude-code/testing'
import { initialState } from '../hooks/core'
import type { AgentStatus } from '../hooks/core'
import { DUE, LATEST, SESSION, T0, calibration, config, fresh, helper, tickAt } from './core-fixtures'

describe('The frozen interface: initialState', () => {
  test('a new state holds the session id, no helpers and no pings', () => {
    const s = initialState(SESSION)
    expect(s.v).toBe(2)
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

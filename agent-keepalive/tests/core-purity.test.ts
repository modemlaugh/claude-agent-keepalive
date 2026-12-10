// docs/design.md, "The frozen interface" (each function returns a new state
// and leaves its input unchanged) and "State and reloads" (the whole state is
// plain JSON: a reload resumes it).
import { describe, expect, test } from 'claude-code/testing'
import { initialState, launchFailed, launched, pingEnded, stepFinished, stepStarted, tick, warmCount } from '../hooks/core'
import type { CoreState } from '../hooks/core'
import {
  DEPTH,
  DUE,
  REUSED,
  REWRITTEN,
  SESSION,
  T0,
  calibration,
  config,
  copy,
  fresh,
  helper,
  launchOne,
  measure,
  tickAt,
} from './core-fixtures'

const L0 = T0 + DUE
const R0 = L0 + 1_000
const cfg = config()
const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0 - 20_000)]

/** a state with a helper, a ping in flight with its first step started, and calibration samples */
function busy(): { state: CoreState; key: string } {
  const a = launchOne(fresh(calibration({ delays: [4_000], lateness: [1_000] })), L0, [helper('helper-a', T0)], 'ping-1')
  const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 })
  return { state: s.state, key: a.key }
}

describe('The frozen interface: a function leaves its input unchanged', () => {
  test('initialState leaves the calibration given unchanged', () => {
    const cal = calibration({ delays: [1_000], lateness: [0] })
    const before = copy(cal)
    initialState(SESSION, cal, cfg)
    expect(cal).toEqual(before)
  })
  test('tick', () => {
    const { state } = busy()
    const before = copy(state)
    const agentsBefore = copy(agents)
    tick(state, { now: L0 + 10_000, agents, depthLimit: DEPTH, config: cfg })
    expect(state).toEqual(before)
    expect(agents).toEqual(agentsBefore)
  })
  test('launched', () => {
    const t = tickAt(fresh(), L0, agents)
    const before = copy(t.state)
    launched(t.state, { key: t.launches[0]!.key, pingId: 'ping-1', at: L0, config: cfg })
    expect(t.state).toEqual(before)
  })
  test('launchFailed', () => {
    const t = tickAt(fresh(), L0, agents)
    const before = copy(t.state)
    launchFailed(t.state, { key: t.launches[0]!.key, reason: 'launch-error', at: L0, config: cfg })
    expect(t.state).toEqual(before)
  })
  test('stepStarted', () => {
    const a = launchOne(fresh(), L0, [helper('helper-a', T0)], 'ping-1')
    const before = copy(a.state)
    stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 })
    stepStarted(a.state, { pingId: 'ping-1', index: 1, at: R0 })
    expect(a.state).toEqual(before)
  })
  test('stepFinished', () => {
    const { state } = busy()
    const before = copy(state)
    const u = copy(REWRITTEN)
    stepFinished(state, { pingId: 'ping-1', index: 0, at: R0 + 1_000, usage: u, serverToolUses: 1, config: cfg })
    expect(state).toEqual(before)
    expect(u).toEqual(REWRITTEN)
  })
  test('pingEnded', () => {
    const { state } = busy()
    const before = copy(state)
    pingEnded(state, { pingId: 'ping-1', status: 'completed', at: R0 + 2_000, config: cfg })
    expect(state).toEqual(before)
  })
  test('warmCount', () => {
    const m = measure(launchOne(fresh(), L0, [helper('helper-a', T0)], 'ping-1').state, 'ping-1', R0, REUSED)
    const before = copy(m.state)
    warmCount(m.state, { now: R0 + 1_000, agents, config: cfg })
    expect(m.state).toEqual(before)
  })
})

describe('State and reloads: the state is plain JSON', () => {
  test('a state survives JSON and back unchanged', () => {
    const { state } = busy()
    expect(copy(state)).toEqual(state)
  })
  test('after a reload, tick gives the same result', () => {
    const { state } = busy()
    const input = { now: L0 + 65_000, agents, depthLimit: DEPTH, config: cfg }
    expect(tick(copy(state), input)).toEqual(tick(state, input))
  })
  test('after a reload, launched and launchFailed give the same result', () => {
    const t = tickAt(fresh(), L0, agents)
    const key = t.launches[0]!.key
    const li = { key, pingId: 'ping-1', at: L0, config: cfg }
    expect(launched(copy(t.state), li)).toEqual(launched(t.state, li))
    const fi = { key, reason: 'launch-denied' as const, at: L0, config: cfg }
    expect(launchFailed(copy(t.state), fi)).toEqual(launchFailed(t.state, fi))
  })
  test('after a reload, stepStarted, stepFinished and pingEnded give the same result', () => {
    const a = launchOne(fresh(), L0, [helper('helper-a', T0)], 'ping-1')
    const si = { pingId: 'ping-1', index: 0, at: R0 }
    expect(stepStarted(copy(a.state), si)).toEqual(stepStarted(a.state, si))
    const s = stepStarted(a.state, si).state
    const fi = { pingId: 'ping-1', index: 0, at: R0 + 1_000, usage: REUSED, serverToolUses: 0, config: cfg }
    expect(stepFinished(copy(s), fi)).toEqual(stepFinished(s, fi))
    const f = stepFinished(s, fi).state
    const ei = { pingId: 'ping-1', status: 'completed' as const, at: R0 + 2_000, config: cfg }
    expect(pingEnded(copy(f), ei)).toEqual(pingEnded(f, ei))
  })
  test('after a reload, warmCount gives the same result', () => {
    const m = measure(launchOne(fresh(), L0, [helper('helper-a', T0)], 'ping-1').state, 'ping-1', R0, REUSED)
    const wi = { now: R0 + 1_000, agents, config: cfg }
    expect(warmCount(copy(m.state), wi)).toBe(warmCount(m.state, wi))
  })
  test('a ping in flight across a reload is still known: its result after the reload is the generation result', () => {
    const { state } = busy()
    const reloaded = copy(state)
    const f = stepFinished(reloaded, { pingId: 'ping-1', index: 0, at: R0 + 1_000, usage: REUSED, serverToolUses: 0, config: cfg })
    expect(f.state.helpers['helper-a']?.base).toBe(R0)
    expect(f.logs.filter(l => l.event === 'ping')).toHaveLength(1)
  })
})

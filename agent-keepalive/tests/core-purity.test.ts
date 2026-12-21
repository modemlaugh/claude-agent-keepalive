// docs/design.md, "The frozen interface" (each function returns a new state
// and leaves its input unchanged) and "State and reloads" (the whole state is
// plain JSON: a reload resumes it).
import { describe, expect, test } from 'claude-code/testing'
import { initialState, pingRefused, pingSettled, readResult, tick, warmCount } from '../hooks/core'
import {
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
  wholePing,
} from './core-fixtures'

const L0 = T0 + DUE
const R0 = L0 + 1_000
const cfg = config()
const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0 - 20_000)]

/** a state with a helper, a ping in flight, and calibration samples */
const busy = () => launchOne(fresh(calibration({ delays: [4_000], lateness: [1_000] })), L0, [helper('helper-a', T0)])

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
    tick(state, { now: L0 + 10_000, agents, config: cfg })
    tick(state, { now: L0 + 10_000, agents, config: cfg, firstTick: true })
    expect(state).toEqual(before)
    expect(agents).toEqual(agentsBefore)
  })
  test('pingRefused', () => {
    const { state, id } = busy()
    const before = copy(state)
    pingRefused(state, { id, at: L0, config: cfg })
    expect(state).toEqual(before)
  })
  test('pingSettled', () => {
    const { state, id } = busy()
    const before = copy(state)
    const result = { ran: true as const, usage: copy(REWRITTEN) }
    pingSettled(state, { id, result, requestAt: R0, at: R0 + 1_000, config: cfg })
    expect(state).toEqual(before)
    expect(result).toEqual({ ran: true, usage: REWRITTEN })
  })
  test('readResult', () => {
    const raw = { isAnswered: true, text: 'ok', usage: copy(REUSED), model: 'm' }
    const before = copy(raw)
    const read = readResult(raw)
    expect(raw).toEqual(before)
    // the usage it gives is its own, not the result's
    if (read.ran) read.usage.input_tokens = 7
    expect(raw).toEqual(before)
  })
  test('warmCount', () => {
    const m = wholePing(fresh(), L0, [helper('helper-a', T0)], R0, REUSED)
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
    const input = { now: L0 + 65_000, agents, config: cfg, firstTick: true }
    expect(tick(copy(state), input)).toEqual(tick(state, input))
  })
  test('read back from JSON, pingSettled and pingRefused give the same result', () => {
    const { state, id } = busy()
    for (const result of [{ ran: true, usage: REUSED }, { ran: false, reason: 'timeout' }] as const) {
      const input = { id, result, requestAt: R0, at: R0 + 1_000, config: cfg }
      expect(pingSettled(copy(state), input)).toEqual(pingSettled(state, input))
    }
    const input = { id, at: L0, config: cfg }
    expect(pingRefused(copy(state), input)).toEqual(pingRefused(state, input))
  })
  test('after a reload, warmCount gives the same result', () => {
    const m = wholePing(fresh(), L0, [helper('helper-a', T0)], R0, REUSED)
    const wi = { now: R0 + 1_000, agents, config: cfg }
    expect(warmCount(copy(m.state), wi)).toBe(warmCount(m.state, wi))
  })
  test("a ping in flight read back from JSON is still known: its result is the generation's", () => {
    const { state, id } = busy()
    const r = measure(copy(state), id, R0, REUSED)
    expect(r.state.helpers['helper-a']?.base).toBe(R0)
    expect(r.logs.filter(l => l.event === 'ping')).toHaveLength(1)
  })
})

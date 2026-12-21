// docs/design.md, "A ping's life" (launch, result, the deadline)
// and "A ping's outcome" (what each outcome does, the spend).
import { describe, expect, test } from 'claude-code/testing'
import { pingSettled } from '../hooks/core'
import type { CoreState } from '../hooks/core'
import {
  DUE,
  PARTLY_LARGE,
  PARTLY_SMALL,
  REUSED,
  REWRITTEN,
  T0,
  UNCACHED,
  config,
  copy,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  near,
  one,
  refuse,
  tickAt,
  wholePing,
} from './core-fixtures'

const A = [helper('helper-a', T0)]
const L0 = T0 + DUE
const R0 = L0 + 1_000

describe("A ping's life: launch", () => {
  test('a ping is in flight from the tick that launches it', () => {
    const t = tickAt(fresh(), L0, A)
    const ping = t.state.pings[one(t.launches).id]
    expect(ping?.helperId).toBe('helper-a')
    expect(ping?.gen).toBe(T0)
    expect(ping?.base).toBe(T0)
    expect(ping?.launchAt).toBe(L0)
  })
})

describe("A ping's life: the result", () => {
  test('a result records the delay and frees the slot', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    expect(m.state.calibration.delays).toEqual([1_000])
    expect(m.state.pings).toEqual({})
  })
})

describe("A ping's outcome: what each does for a ping of the current generation", () => {
  test("reused: the base becomes the ping's start, the helper is warm, the prefix is measured", () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    const h = m.state.helpers['helper-a']
    expect(h?.base).toBe(R0)
    expect(h?.warm).toBe(true)
    expect(h?.prefix).toBe(100_000)
    expect(h?.mark).toBeUndefined()
    expect(one(lines(m.logs, 'ping')).outcome).toBe('reused')
  })
  test('rewritten that is not a confirmed miss: suspended, with one stop line; no more pings this generation', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REWRITTEN)
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
    const t = tickAt(m.state, R0 + DUE, A)
    expect(t.launches).toEqual([])
    expect(one(lines([...m.logs, ...t.logs], 'stop', 'suspended')).helper).toBe('helper-a')
  })
  test('partly with W >= 0.1 * P: a large write with no known cause, suspended', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, PARTLY_LARGE)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('partly')
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
  })
  test('partly with a small write: no change to the base, no mark', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, PARTLY_SMALL)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('partly')
    expect(m.state.helpers['helper-a']?.base).toBe(T0)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
    expect(lines(m.logs, 'stop')).toEqual([])
  })
  test('uncached: no change to the base, no mark', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, UNCACHED)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('uncached')
    expect(m.state.helpers['helper-a']?.base).toBe(T0)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
  })
  test("every ping's weighted cost is added to its generation's spend, whatever its outcome", () => {
    // first ping reused (6000), second ping uncached (100000 + 10 * 5 = 100050)
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    near(r.state.helpers['helper-a']?.spent, 6_000)
    const a = launchOne(r.state, R0 + DUE, A)
    const m = measure(a.state, a.id, R0 + DUE + 1_000, UNCACHED)
    near(m.state.helpers['helper-a']?.spent, 106_050)
  })
  test('a suspending ping is added to the spend too', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REWRITTEN)
    near(m.state.helpers['helper-a']?.spent, 125_050)
  })
  test('the ping count of the generation counts launches', () => {
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    expect(r.state.helpers['helper-a']?.pings).toBe(1)
  })
})

describe("A ping's life: the deadline", () => {
  test('before deadlineMs after its launch, a ping stays in flight', () => {
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 55_000, A)
    expect(t.logs.filter(l => l.event === 'ping')).toEqual([])
    expect(Object.keys(t.state.pings)).toHaveLength(1)
  })
  test('a ping with no result past its deadline is logged failed (deadline), frees its slot and starts the back-off', () => {
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 65_000, A)
    const line = one(lines(t.logs, 'ping'))
    expect(line.outcome).toBe('failed')
    expect(line.reason).toBe('deadline')
    expect(line.ping).toBe('helper-a@1270000')
    expect(t.state.pings).toEqual({})
    expect(t.state.backoffMs).toBe(30_000)
  })
  test('a ping that settled has no line and no back-off at its deadline', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    const t = tickAt(m.state, L0 + 65_000, A)
    expect(lines(t.logs, 'ping')).toEqual([])
    expect(t.state.pings).toEqual({})
    expect(t.state.backoffMs).toBe(0)
  })
  test('the deadline follows the config deadlineMs', () => {
    const cfg = config({ deadlineMs: 10_000 })
    const a = launchOne(fresh(undefined, cfg), L0, A, cfg)
    const t = tickAt(a.state, L0 + 15_000, A, cfg)
    expect(one(lines(t.logs, 'ping', 'deadline')).helper).toBe('helper-a')
    expect(t.state.pings).toEqual({})
  })
  test('many deadlines at once: each ping is logged and frees its slot', () => {
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, agents)
    expect(t1.launches).toHaveLength(3)
    const t2 = tickAt(t1.state, L0 + 65_000, agents)
    const failed = lines(t2.logs, 'ping', 'deadline')
    expect(failed).toHaveLength(3)
    expect(failed.map(l => l.helper).sort()).toEqual(['helper-a', 'helper-b', 'helper-c'])
    expect(t2.state.pings).toEqual({})
  })
})

describe("A ping's life: a result or a refusal of a ping that is not in flight", () => {
  const changesNothing = (state: CoreState, id: string, at: number) => {
    const before = copy(state)
    for (const result of [{ ran: true, usage: REUSED }, { ran: false, reason: 'api-error' }] as const) {
      expect(pingSettled(state, { id, result, requestAt: R0, at, config: config() })).toEqual({ state: before, logs: [] })
    }
    expect(refuse(state, id, at)).toEqual({ state: before, logs: [] })
  }
  test('a result and a refusal of an unknown ping change nothing', () => {
    changesNothing(launchOne(fresh(), L0, A).state, 'helper-a@404', L0 + 5_000)
  })
  test('a result and a refusal of a ping that settled change nothing', () => {
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    changesNothing(r.state, r.id, R0 + 9_000)
  })
  test('a result and a refusal of a ping past its deadline change nothing', () => {
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 65_000, A)
    expect(lines(t.logs, 'ping', 'deadline')).toHaveLength(1)
    changesNothing(t.state, a.id, L0 + 66_000)
  })
  test('a result of a ping that is no longer in flight changes nothing', () => {
    // the ping was closed by a reload; its helper has a new ping in flight on the same tick
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 5_000, A, config(), true)
    expect(Object.keys(t.state.pings)).toEqual(['helper-a@1275000'])
    changesNothing(t.state, a.id, L0 + 6_000)
  })
})

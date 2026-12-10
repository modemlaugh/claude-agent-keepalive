// docs/design.md, "A ping's life" (launch, one step, the deadline, the end)
// and "A ping's outcome" (what each outcome does, the spend).
import { describe, expect, test } from 'claude-code/testing'
import { launchFailed, launched, pingEnded, stepFinished, stepStarted } from '../hooks/core'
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
  end,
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

const A = [helper('helper-a', T0)]
const L0 = T0 + DUE
const R0 = L0 + 1_000

describe("A ping's life: launch", () => {
  test('launched maps the agent id to the launch', () => {
    const t = tickAt(fresh(), L0, A)
    const key = one(t.launches).key
    const l = launched(t.state, { key, pingId: 'ping-1', at: L0, config: config() })
    expect(l.state.pings[key]?.pingId).toBe('ping-1')
    expect(l.state.pings[key]?.helperId).toBe('helper-a')
    expect(l.logs).toEqual([])
  })
  test('a ping is in flight from the tick that launches it', () => {
    const t = tickAt(fresh(), L0, A)
    const key = one(t.launches).key
    expect(t.state.pings[key]?.helperId).toBe('helper-a')
    expect(t.state.pings[key]?.gen).toBe(T0)
    expect(t.state.pings[key]?.base).toBe(T0)
    expect(t.state.pings[key]?.launchAt).toBe(L0)
    expect(t.state.pings[key]?.measured).toBe(false)
  })
  for (const reason of ['launch-denied', 'launch-error'] as const) {
    test(`launchFailed (${reason}) logs a failed ping line, frees the slot and starts the back-off`, () => {
      const cfg = config()
      const t = tickAt(fresh(), L0, A, cfg)
      const key = one(t.launches).key
      const f = launchFailed(t.state, { key, reason, at: L0, config: cfg })
      const line = one(f.logs)
      expect(line.event).toBe('ping')
      expect(line.outcome).toBe('failed')
      expect(line.reason).toBe(reason)
      expect(line.helper).toBe('helper-a')
      expect(line.gen).toBe(T0)
      expect(line.launchAt).toBe(L0)
      expect(line.ping).toBeUndefined()
      expect(f.state.pings[key]).toBeUndefined()
      expect(f.state.backoffMs).toBe(30_000)
      expect(f.state.helpers['helper-a']?.launchFailures).toBe(1)
    })
  }
})

describe("A ping's life: one step", () => {
  test('stepStarted answers pass at index 0', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    expect(stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 }).answer).toBe('pass')
  })
  test('stepStarted answers end at every later index (a fork that keeps calling tools)', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    let s: CoreState = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 }).state
    s = stepFinished(s, { pingId: 'ping-1', index: 0, at: R0 + 1_000, usage: REUSED, serverToolUses: 0, config: config() }).state
    for (const index of [1, 2, 3, 10]) {
      const r = stepStarted(s, { pingId: 'ping-1', index, at: R0 + 1_000 + index * 100 })
      expect(r.answer).toBe('end')
      s = r.state
    }
  })
  test('the first step records its time as the request time', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 })
    expect(s.state.pings[a.key]?.requestAt).toBe(R0)
  })
  test('the first step result records the delay and marks the ping measured', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REUSED)
    expect(m.state.calibration.delays).toEqual([1_000])
    expect(m.state.pings[a.key]?.measured).toBe(true)
  })
})

describe("A ping's outcome: what each does for a ping of the current generation", () => {
  test('reused: the base becomes the first-step time, the helper is warm, the prefix is measured', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REUSED)
    const h = m.state.helpers['helper-a']
    expect(h?.base).toBe(R0)
    expect(h?.warm).toBe(true)
    expect(h?.prefix).toBe(100_000)
    expect(h?.mark).toBeUndefined()
    expect(one(lines(m.logs, 'ping')).outcome).toBe('reused')
  })
  test('rewritten that is not a confirmed miss: suspended, with one stop line; no more pings this generation', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REWRITTEN)
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
    const e = end(m.state, 'ping-1', R0 + 2_000)
    const t = tickAt(e.state, R0 + DUE, A)
    expect(t.launches).toEqual([])
    expect(one(lines([...m.logs, ...e.logs, ...t.logs], 'stop', 'suspended')).helper).toBe('helper-a')
  })
  test('partly with W >= 0.1 * P: a large write with no known cause, suspended', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, PARTLY_LARGE)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('partly')
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
  })
  test('partly with a small write: no change to the base, no mark', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, PARTLY_SMALL)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('partly')
    expect(m.state.helpers['helper-a']?.base).toBe(T0)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
    expect(lines(m.logs, 'stop')).toEqual([])
  })
  test('uncached: no change to the base, no mark', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, UNCACHED)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('uncached')
    expect(m.state.helpers['helper-a']?.base).toBe(T0)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
  })
  test('unknown (no usage): no change to the base, no mark, no prefix', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, null)
    const line = one(lines(m.logs, 'ping'))
    expect(line.outcome).toBe('unknown')
    expect(line.prefix).toBeUndefined()
    expect(m.state.helpers['helper-a']?.base).toBe(T0)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.prefix).toBeUndefined()
  })
  test('a first step that ran a server-side tool marks the helper server-tools for good', () => {
    const cfg = config()
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 })
    const f = stepFinished(s.state, { pingId: 'ping-1', index: 0, at: R0 + 1_000, usage: REUSED, serverToolUses: 2, config: cfg })
    expect(f.state.helpers['helper-a']?.permanent).toBe('server-tools')
  })
  test('no server-side tool: no mark', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REUSED)
    expect(m.state.helpers['helper-a']?.permanent).toBeUndefined()
  })
  test("every ping's weighted cost is added to its generation's spend, whatever its outcome", () => {
    // first ping reused (6000), second ping uncached (100000 + 10 * 5 = 100050)
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    near(r.state.helpers['helper-a']?.spent, 6_000)
    const a = launchOne(r.state, R0 + DUE, A, 'ping-2')
    const m = measure(a.state, 'ping-2', R0 + DUE + 1_000, UNCACHED)
    near(m.state.helpers['helper-a']?.spent, 106_050)
  })
  test('a suspending ping is added to the spend too', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REWRITTEN)
    near(m.state.helpers['helper-a']?.spent, 125_050)
  })
  test('the ping count of the generation counts launches', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(r.state.helpers['helper-a']?.pings).toBe(1)
  })
})

describe("A ping's life: the deadline", () => {
  test('before deadlineMs after its launch, a ping is not stopped', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 55_000, A)
    expect(t.stops).toEqual([])
    expect(Object.keys(t.state.pings)).toHaveLength(1)
  })
  test('a ping with no first-step result past its deadline is stopped, logged failed (deadline), frees its slot and starts the back-off', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 65_000, A)
    expect(t.stops).toEqual(['ping-1'])
    const line = one(lines(t.logs, 'ping'))
    expect(line.outcome).toBe('failed')
    expect(line.reason).toBe('deadline')
    expect(line.ping).toBe('ping-1')
    expect(t.state.pings).toEqual({})
    expect(t.state.backoffMs).toBe(30_000)
  })
  test('a ping that had its first-step result is stopped at its deadline with no failed line and no back-off', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REUSED)
    const t = tickAt(m.state, L0 + 65_000, A)
    expect(t.stops).toEqual(['ping-1'])
    expect(lines(t.logs, 'ping')).toEqual([])
    expect(t.state.pings).toEqual({})
    expect(t.state.backoffMs).toBe(0)
  })
  test('the deadline follows the config deadlineMs', () => {
    const cfg = config({ deadlineMs: 10_000 })
    const a = launchOne(fresh(undefined, cfg), L0, A, 'ping-1', cfg)
    const t = tickAt(a.state, L0 + 15_000, A, cfg)
    expect(t.stops).toEqual(['ping-1'])
  })
  test('many deadlines at once: each ping is stopped, logged and frees its slot', () => {
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, agents)
    expect(t1.launches).toHaveLength(3)
    let s = t1.state
    t1.launches.forEach((l, i) => {
      s = launched(s, { key: l.key, pingId: `ping-${i + 1}`, at: L0, config: config() }).state
    })
    const t2 = tickAt(s, L0 + 65_000, agents)
    expect([...t2.stops].sort()).toEqual(['ping-1', 'ping-2', 'ping-3'])
    const failed = lines(t2.logs, 'ping', 'deadline')
    expect(failed).toHaveLength(3)
    expect(failed.map(l => l.helper).sort()).toEqual(['helper-a', 'helper-b', 'helper-c'])
    expect(t2.state.pings).toEqual({})
  })
  test('many measured deadlines at once free every slot for due pings in the same tick', () => {
    const first = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, first)
    let s = t1.state
    t1.launches.forEach((l, i) => {
      s = launched(s, { key: l.key, pingId: `ping-${i + 1}`, at: L0, config: config() }).state
      s = measure(s, `ping-${i + 1}`, R0, REUSED).state
    })
    const later = [...first, helper('helper-d', T0 + 65_000), helper('helper-e', T0 + 65_000), helper('helper-f', T0 + 65_000)]
    const t2 = tickAt(s, L0 + 65_000, later)
    expect(t2.stops).toHaveLength(3)
    expect(t2.launches.map(l => l.helperId)).toEqual(['helper-d', 'helper-e', 'helper-f'])
  })
})

describe("A ping's life: the end", () => {
  for (const status of ['completed', 'failed', 'stopped'] as const) {
    test(`pingEnded (${status}) after the first-step result frees the slot and logs nothing more`, () => {
      const a = launchOne(fresh(), L0, A, 'ping-1')
      const m = measure(a.state, 'ping-1', R0, REUSED)
      const e = pingEnded(m.state, { pingId: 'ping-1', status, at: R0 + 2_000, config: config() })
      expect(e.logs).toEqual([])
      expect(e.state.pings).toEqual({})
    })
    test(`pingEnded (${status}) with no first-step result before the deadline is a failed ping (ended-early)`, () => {
      const a = launchOne(fresh(), L0, A, 'ping-1')
      const e = pingEnded(a.state, { pingId: 'ping-1', status, at: L0 + 5_000, config: config() })
      const line = one(e.logs)
      expect(line.event).toBe('ping')
      expect(line.outcome).toBe('failed')
      expect(line.reason).toBe('ended-early')
      expect(line.ping).toBe('ping-1')
      expect(e.state.pings).toEqual({})
      expect(e.state.backoffMs).toBe(30_000)
    })
  }
  test('pingEnded of an unknown ping changes nothing', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const before = copy(a.state)
    const e = pingEnded(a.state, { pingId: 'ping-404', status: 'completed', at: L0 + 5_000, config: config() })
    expect(e.state).toEqual(before)
    expect(e.logs).toEqual([])
  })
  test('pingEnded of a ping that already ended changes nothing', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    const before = copy(r.state)
    const e = pingEnded(r.state, { pingId: 'ping-1', status: 'completed', at: R0 + 9_000, config: config() })
    expect(e.state).toEqual(before)
    expect(e.logs).toEqual([])
  })
  test('pingEnded of a ping stopped at its deadline changes nothing', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 65_000, A)
    const before = copy(t.state)
    const e = pingEnded(t.state, { pingId: 'ping-1', status: 'stopped', at: L0 + 66_000, config: config() })
    expect(e.state).toEqual(before)
    expect(e.logs).toEqual([])
  })
  test('a step result of a ping that is no longer in flight changes nothing', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 65_000, A)
    const before = copy(t.state)
    const f = stepFinished(t.state, { pingId: 'ping-1', index: 0, at: L0 + 66_000, usage: REUSED, serverToolUses: 0, config: config() })
    expect(f.state).toEqual(before)
    expect(f.logs).toEqual([])
  })
})

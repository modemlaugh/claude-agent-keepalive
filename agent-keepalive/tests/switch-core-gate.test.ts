// the core while the session's switch is off: docs/design.md, "The switch for a
// session", "While the switch is off".
import { describe, expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG, discardUnsent, tick, warmCount } from '../hooks/core'
import type { AgentView, CoreState } from '../hooks/core'
import { DUE, LATEST, REUSED, T0, copy, fresh, helper, launchOne, lines, measure, tickAt } from './core-fixtures'

const off = (state: CoreState): CoreState => ({ ...state, pingsOff: true })
const on = (state: CoreState): CoreState => ({ ...state, pingsOff: undefined })
const typed = (id: string): AgentView => ({ ...helper(id, T0), type: 'reviewer' })

/** when the first ping of a helper that last asked at T0 launches */
const AT = T0 + DUE

/** a ping of helper `a` in flight */
const launched = () => launchOne(tickAt(fresh(), T0, [helper('a', T0)]).state, AT, [helper('a', T0)])

/** a state whose helper `a` had a ping that reused its prefix */
function warm(): CoreState {
  const run = launched()
  return measure(run.state, run.id, AT, REUSED).state
}

describe('off launches nothing and judges no helper', () => {
  test('a due helper gets no ping, no mark and no line; on again, it gets one', () => {
    const before = tickAt(off(fresh()), T0, [helper('a', T0)]).state
    const out = tickAt(before, T0 + DUE, [helper('a', T0)])
    expect([out.launches, out.logs, Object.keys(out.state.pings), out.state.helpers.a?.pings]).toEqual([[], [], [], 0])
    expect(out.state.pingsOff).toBe(true)
    const again = tickAt(on(out.state), T0 + DUE + 10_000, [helper('a', T0)])
    expect(again.launches).toEqual([{ id: `a@${T0 + DUE + 10_000}`, helperId: 'a' }])
  })

  test('a helper past its latest time gets no `cold` stop while off, and gets it at the first tick on', () => {
    const before = tickAt(off(fresh()), T0, [helper('a', T0)]).state
    const out = tickAt(before, T0 + LATEST + 40_000, [helper('a', T0)])
    expect([out.logs, out.state.helpers.a?.mark]).toEqual([[], undefined])
    const again = tickAt(on(out.state), T0 + LATEST + 50_000, [helper('a', T0)])
    expect([again.launches, lines(again.logs, 'stop', 'cold').length, again.state.helpers.a?.mark]).toEqual([[], 1, 'cold'])
  })

  test('a helper that spent what a ping can save gets no `exhausted` stop while off', () => {
    const state = warm()
    const spent = { ...state, helpers: { a: { ...state.helpers.a!, spent: 1_000_000 } } }
    const base = spent.helpers.a.base
    const out = tickAt(off(spent), base + DUE, [helper('a', T0)])
    expect([out.logs, out.state.helpers.a?.mark]).toEqual([[], undefined])
    expect(lines(tickAt(on(out.state), base + DUE + 10_000, [helper('a', T0)]).logs, 'stop', 'exhausted')).toHaveLength(1)
  })

  test('a helper of a marked agent type gets no `unshared` stop while off; the line about the type stays', () => {
    const seen = [{ id: 'x', at: T0, zero: true }, { id: 'y', at: T0, zero: true }]
    const marked = fresh({ pingAfterMs: DUE, delays: [], lateness: [], unshared: [{ project: '/projects/demo', type: 'reviewer', seen }] })
    const out = tickAt(off(marked), T0, [typed('a')])
    expect([out.logs.map(one => one.event), lines(out.logs, 'calibrate', 'unshared').length]).toEqual([['calibrate'], 1])
    expect(lines(tickAt(on(out.state), T0 + 10_000, [typed('a')]).logs, 'stop', 'unshared')).toHaveLength(1)
  })

  test('no `backoff` and no `no-slot` skip while off', () => {
    const rows = ['a', 'b', 'c', 'd'].map(id => helper(id, T0))
    const before = tickAt(off(fresh()), T0, rows).state
    for (const backoffUntil of [0, AT + 60_000]) {
      const out = tickAt({ ...before, backoffUntil }, AT, rows)
      expect([out.launches, out.logs]).toEqual([[], []])
    }
  })
})

describe('off keeps the books', () => {
  test('a new request starts a generation, and an ended helper is dropped', () => {
    const before = tickAt(off(fresh()), T0, [helper('a', T0), helper('b', T0)]).state
    const out = tickAt(before, T0 + 10_000, [helper('a', T0 + 8000), helper('b', T0, { status: 'completed' })])
    expect([Object.keys(out.state.helpers), out.state.helpers.a?.gen]).toEqual([['a'], T0 + 8000])
  })

  test('a ping past its deadline fails, and starts the back-off', () => {
    const run = launched()
    const at = AT + DEFAULT_CONFIG.deadlineMs
    const out = tickAt(off(run.state), at, [helper('a', T0)])
    expect([out.logs.map(one => [one.event, one.outcome, one.reason]), out.state.pings, out.state.backoffUntil])
      .toEqual([[['ping', 'failed', 'deadline']], {}, at + DEFAULT_CONFIG.backoffBaseMs])
  })

  test('the first tick of a copy closes the pings left in flight', () => {
    const run = launched()
    const out = tickAt(off(run.state), AT + 1000, [helper('a', T0)], DEFAULT_CONFIG, true)
    expect([out.logs.map(one => one.reason), out.launches, out.state.pingsOff]).toEqual([['reload'], [], true])
  })

  test('a late tick records its lateness', () => {
    const before = tickAt(off(fresh()), T0, [helper('a', T0)]).state
    const out = tickAt(before, T0 + DEFAULT_CONFIG.tickMs + 7_000, [helper('a', T0)])
    expect(out.state.calibration.lateness).toEqual([7_000])
  })

  test('the result of a ping that was sent counts as before', () => {
    const run = launched()
    const out = measure(off(run.state), run.id, AT + 1000, REUSED)
    expect([out.state.helpers.a?.warm, out.state.helpers.a?.spent, lines(out.logs, 'ping').length, out.state.pingsOff])
      .toEqual([true, lines(out.logs, 'ping')[0]?.cost, 1, true])
  })
})

describe('the status line\'s count', () => {
  test('0 while off, and the helper is still warm when on again', () => {
    const state = warm()
    const input = { now: T0 + DUE + 5000, agents: [helper('a', T0)], config: DEFAULT_CONFIG }
    expect([warmCount(state, input), warmCount(off(state), input), warmCount(on(off(state)), input)]).toEqual([1, 0, 1])
  })
})

describe('discardUnsent', () => {
  test('frees the slot and takes the ping out of the count, and changes nothing else', () => {
    const run = launched()
    const input = copy(run.state)
    const out = discardUnsent(run.state, run.id)
    expect(out).toEqual({ ...input, pings: {}, helpers: { a: { ...input.helpers.a!, pings: 0 } } })
    expect(copy(run.state)).toEqual(input)
  })

  test('the ping count never goes below 0', () => {
    const run = launched()
    const state = { ...run.state, helpers: { a: { ...run.state.helpers.a!, pings: 0 } } }
    expect(discardUnsent(state, run.id).helpers.a?.pings).toBe(0)
  })

  test('a ping of an older generation only frees its slot', () => {
    const run = launched()
    const next = tick(run.state, { now: AT + 5000, agents: [helper('a', AT + 1000)], config: DEFAULT_CONFIG }).state
    const out = discardUnsent({ ...next, helpers: { a: { ...next.helpers.a!, pings: 1 } } }, run.id)
    expect([out.pings, out.helpers.a?.pings]).toEqual([{}, 1])
  })

  test('nothing for an id that is not in flight, nor for a helper that is gone', () => {
    const run = launched()
    expect(discardUnsent(run.state, 'constructor')).toEqual(copy(run.state))
    expect(discardUnsent({ ...run.state, helpers: {} }, run.id).pings).toEqual({})
  })
})

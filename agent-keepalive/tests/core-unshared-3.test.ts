import { expect, test } from 'claude-code/testing'
import { mergeUnshared, warmCount } from '../hooks/core'
import type { AgentView, UnsharedEntry } from '../hooks/core'
import { DUE, REUSED, REWRITTEN, T0, calibration, config, fresh, helper, launchOne, lines, measure, pingRow, tickAt, wholePing } from './core-fixtures'
// probes of the third open search of #28 (candidate 6a88620), the core alone.
// each test states what the design or the issue's ruling says; a pass means the
// candidate holds it.

const typed = (id: string, at: number, type: string | undefined): AgentView => ({ ...helper(id, at), type })

// frozen interface: "Each function returns a new state and leaves its input unchanged."
test('probe: mergeUnshared leaves both lists unchanged', () => {
  const own: UnsharedEntry[] = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }] }, { project: '/projects/demo', type: 'y', seen: [{ id: 'seed0', at: T0, zero: false }] }]
  const other: UnsharedEntry[] = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }, { project: '/projects/demo', type: 'y', seen: [{ id: 'old0', at: T0 - 1, zero: true }, { id: 'old1', at: T0 - 1, zero: true }] }]
  const before = JSON.stringify([own, other])
  const merged = mergeUnshared(own, other, { now: T0, config: config() })
  expect(merged).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }, { project: '/projects/demo', type: 'y', seen: [{ id: 'old1', at: T0 - 1, zero: true }, { id: 'seed0', at: T0, zero: false }] }])
  expect(JSON.stringify([own, other])).toBe(before)
})

// status line: a helper whose type has a count but no mark is eligible, and counts when warm
test('probe: warmCount counts a warm helper whose type has a count and no mark', () => {
  const r = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REUSED)
  const counted = { ...r.state, calibration: { ...r.state.calibration, unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0 + DUE + 1_000, zero: true }] }] } }
  expect(warmCount(counted, { now: T0 + DUE + 10_000, agents: [typed('a', T0, 'x')], config: config() })).toBe(1)
})

// "Each agent type that a ping has judged has one entry"; "A `reused` ping of the type sets the
// count back to 0 ... and dates the entry by its result."
test('probe: a reused ping of a type with no entry yet gives it an entry with count 0', () => {
  const r = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REUSED)
  expect(r.state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'p1', at: T0 + DUE + 2_000, zero: false }] }])
})

// probe U28-s2 of the third open search of #28 (candidate 6a88620), the core
// alone, in a file of its own so that it loads on 229d03b too.

// U28-s2: design, Calibration, "Unshared agent types": "A `reused` ping of the type sets the count
// back to 0"; the constant: "pings in a row of one agent type that read none of the cache in time";
// the ruling: "a type is marked only after maxUnsharedPings (2) such pings in a row".
test('U28-s2: a superseded ping of the type that reused the prefix breaks the row: no mark', () => {
  // a's ping reads nothing, in time: count 1
  const r1 = wholePing(fresh(), T0 + DUE, [typed('a', T0, 'x')], 'p1', T0 + DUE + 1_000, REWRITTEN)
  expect(r1.state.calibration.unshared?.[0]?.seen.length).toBe(1)
  // b's ping launches; b's next real request starts while it runs (superseded); the ping reads the prefix
  const l = launchOne(r1.state, T0 + DUE + 10_000, [typed('a', T0, 'x'), typed('b', T0 + 10_000, 'x')], 'p2')
  const t = tickAt(l.state, T0 + DUE + 12_500, [typed('a', T0, 'x'), typed('b', T0 + DUE + 12_000, 'x'), pingRow('p2', 'b', null)])
  const m = measure(t.state, 'p2', T0 + DUE + 13_000, REUSED)
  expect(lines(m.logs, 'ping')[0]?.outcome).toBe('reused')
  expect(lines(m.logs, 'ping')[0]?.superseded).toBe(true)
  // c's ping reads nothing, in time
  const rows = [typed('a', T0, 'x'), typed('b', T0 + DUE + 12_000, 'x'), pingRow('p2', 'b', null), typed('c', T0 + 20_000, 'x')]
  const r3 = wholePing(m.state, T0 + DUE + 20_000, rows, 'p3', T0 + DUE + 21_000, REWRITTEN)
  const marks = lines(r3.logs, 'calibrate', 'unshared')
  // zero-read, reused, zero-read: not two in a row
  expect(marks, JSON.stringify(r3.state.calibration.unshared)).toEqual([])
  expect(r3.state.calibration.unshared?.[0]?.seen.every(o => o.zero)).toBe(false)
})

test('merge sorts types and forgets expired resets', () => {
 expect(mergeUnshared([{ project: '/projects/demo', type: 'z', seen: [{ id: 'seed0', at: T0, zero: false }] },{ project: '/projects/demo', type: 'a', seen: [{ id: 'seed0', at: T0, zero: true }] }],undefined,{now:T0,config:config()}).map(e=>e.type)).toEqual(['a','z'])
 expect(mergeUnshared([{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: false }] }],undefined,{now:T0+config().unsharedForgetMs+1,config:config()})).toEqual([])
})
test('reused ping resets after its helper leaves the list', () => {
 const l=launchOne(fresh(),T0+DUE,[typed('a',T0,'x')],'p')
 const t=tickAt(l.state,T0+DUE+100,[])
 const m=measure(t.state,'p',T0+DUE+1000,REUSED)
 expect(m.state.calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'p', at: T0+DUE+2000, zero: false }] }])
})

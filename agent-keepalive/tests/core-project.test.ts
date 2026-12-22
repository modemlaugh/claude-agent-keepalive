import { test, expect } from 'claude-code/testing'
import { initialState, tick, mergeUnshared, warmCount } from '../hooks/core'
import { config, T0, DUE, helper, launchOne, measure, REWRITTEN, REUSED, fresh } from './core-fixtures'
const cfg = config()
const entry = (project: string, type: string, at = T0) => ({ project, type, seen: [{ id: 'a', at, zero: true }, { id: 'b', at, zero: true }] })
const run = (state: ReturnType<typeof fresh>, project?: string, now = T0 + DUE) => tick(state, { project, now, agents: [{ ...helper('h', T0), type: 'x' }], config: cfg })

test('B1 observations retain launch project and type through project and row changes', { timeoutMs: 300_000 }, () => {
  const l = launchOne(fresh(), T0 + DUE, [{ ...helper('h', T0), type: 'x' }])
  const switched = run(l.state, '/projects/other', T0 + DUE + 5000)
  switched.state.helpers.h!.type = 'changed'
  for (const usage of [REWRITTEN, REUSED]) {
    const r = measure(switched.state, l.id, T0 + DUE + 6000, usage)
    expect(r.state.calibration.unshared?.map(e => [e.project, e.type])).toEqual([['/projects/demo', 'x']])
  }
})

test('B2 B3 B5 only current project holds helpers and affects status; failed read retains it', { timeoutMs: 300_000 }, () => {
  const s = initialState('s', { pingAfterMs: DUE, delays: [], lateness: [], unshared: [entry('/projects/demo', 'x')] })
  expect(run(s).launches).toHaveLength(1)
  const other = run(s, '/projects/other')
  expect(other.launches).toHaveLength(1)
  const held = run(s, '/projects/demo')
  expect(held.launches).toEqual([])
  expect(run(held.state).state.project).toBe('/projects/demo')
  const row = { ...helper('h', T0), type: 'x' }
  other.state.helpers.h!.warm = true
  const count = () => warmCount(other.state, { now: T0 + DUE, agents: [row], config: cfg })
  expect(count()).toBe(1)
  other.state.project = '/projects/demo'
  expect(count()).toBe(0)
  delete other.state.project
  expect(count()).toBe(1)
})

test('B5 a ping launched before any project read adds no observation', { timeoutMs: 300_000 }, () => {
  const l = launchOne(initialState('s'), T0 + DUE, [{ ...helper('h', T0), type: 'x' }])
  l.state.project = '/projects/later'
  expect(measure(l.state, l.id, T0 + DUE, REUSED).state.calibration.unshared ?? []).toEqual([])
})

test('B6 merge validates projects, isolates identical types and ids, sorts project then type', { timeoutMs: 300_000 }, () => {
  const entries = [entry('z', 'a'), entry('a', 'z'), entry('a', 'a')]
  const bad = [undefined, null, 1, {}, []].map(project => ({ ...entry('x', 'x'), project }))
  expect(mergeUnshared(entries, bad as never, { now: T0, config: cfg })).toEqual([entries[2], entries[1], entries[0]])
})

test('B8 B10 tick logs store marks, project transitions and expiry in type name order', { timeoutMs: 300_000 }, () => {
  const s = initialState('s', { pingAfterMs: DUE, delays: [], lateness: [], unshared: [entry('a', 'z'), entry('a', 'a'), entry('b', 'm')] })
  expect(s.unsharedMarked ?? []).toEqual([])
  const first = run(s, 'a')
  const records = (r: ReturnType<typeof run>) => r.logs.filter(l => l.event === 'calibrate' && l.agentType !== undefined)
  expect(records(first).map(l => [l.agentType, l.reason, l.at, l.fromMs, l.pingAfterMs])).toEqual(['a', 'z'].map(t => [t, 'unshared', T0 + DUE, DUE, DUE]))
  expect(first.state.unsharedMarked).toEqual(['a', 'z'])
  expect(records(run(first.state, 'a', T0 + DUE + 5000))).toEqual([])
  const switched = run(first.state, 'b', T0 + DUE + 5000)
  expect(records(switched).map(l => [l.agentType, l.reason])).toEqual([['a', 'unshared-end'], ['m', 'unshared'], ['z', 'unshared-end']])
  const expired = run(switched.state, 'b', T0 + cfg.unsharedForgetMs + 1)
  expect(records(expired).map(l => [l.agentType, l.reason])).toEqual([['m', 'unshared-end']])
  expect(expired.state.unsharedMarked).toEqual([])
})

test('B9 result learns mark silently; transient marks between ticks log nothing', { timeoutMs: 300_000 }, () => {
  const s = fresh({ pingAfterMs: DUE, delays: [], lateness: [], unshared: [{ ...entry('/projects/demo', 'x'), seen: [{ id: 'seed', at: T0, zero: true }] }] })
  const l = launchOne(s, T0 + DUE, [{ ...helper('h', T0), type: 'x' }])
  const r = measure(l.state, l.id, T0 + DUE, REWRITTEN)
  expect(r.logs.filter(l => l.event === 'calibrate' && l.agentType !== undefined)).toEqual([])
  expect(run(r.state).logs.some(l => l.event === 'calibrate' && l.reason === 'unshared')).toBe(true)
  r.state.calibration.unshared = []
  expect(run(r.state).logs.filter(l => l.event === 'calibrate' && l.agentType !== undefined)).toEqual([])
})

import { unsharedReference, unsharedRandom } from './core-fixtures'
test('B6 project and type union laws follow independent reference, seed 28, 1000 cases', { timeoutMs: 300_000 }, () => {
  const rnd = unsharedRandom(28)
  const projects = ['', '/projects/a', '/projects/a/', 'z', '__proto__']
  const types = ['', 'a', 'z', '__proto__']
  for (let i = 0; i < 1000; i++) {
    const lists = Array.from({ length: 3 }, () => projects.flatMap(project => types.map(type => ({ project, type, seen: Array.from({ length: 6 }, (_, j) => ({ id: `p${j}`, at: T0 + j, zero: j % 2 === 0 })).filter(() => rnd() < .6) }))))
    const m = (a: typeof lists[number], b: typeof lists[number]) => mergeUnshared(a, b, { now: T0, config: cfg })
    expect(m(lists[0]!, lists[1]!)).toEqual(unsharedReference(lists.slice(0, 2), T0, cfg))
    expect(m(lists[0]!, lists[1]!)).toEqual(m(lists[1]!, lists[0]!))
    expect(m(m(lists[0]!, lists[1]!), lists[2]!)).toEqual(m(lists[0]!, m(lists[1]!, lists[2]!)))
  }
})

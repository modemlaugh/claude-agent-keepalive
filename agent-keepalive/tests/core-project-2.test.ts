// the per-project rules of the unshared marks, each at each place of the core
// it applies, with several projects at once and with project names that share
// a prefix (docs/design.md, Calibration, "Unshared agent types"; Eligibility,
// rule 6; The status line).
import { test, expect } from 'claude-code/testing'
import { initialState, tick, launched, stepStarted, stepFinished, warmCount, mergeUnshared } from '../hooks/core'
import type { AgentView, CoreState, LogRecord, UnsharedEntry, Usage } from '../hooks/core'
import { calibration, config, helper, T0, DUE, REWRITTEN, REUSED } from './core-fixtures'

const cfg = config()
// a project, its parent and child folders, a sibling that shares its prefix,
// a prefix of it, the same path with a trailing slash and in another case.
const PROJECTS = ['/projects/app', '/projects/app-2', '/projects/app/sub', '/projects', '/projects/ap', '/projects/app/', '/Projects/app']

const typed = (id: string, at: number, type: string): AgentView => ({ ...helper(id, at), type })
const run = (s: CoreState, now: number, agents: AgentView[], project?: string) => tick(s, { now, agents, depthLimit: 5, config: cfg, project })
const byKey = (a: UnsharedEntry, b: UnsharedEntry) => (a.project < b.project ? -1 : a.project > b.project ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : 0)
const sorted = (list: UnsharedEntry[]) => [...list].sort(byKey)
// a calibrate line about an agent type, or with an unshared reason
const typeLines = (logs: readonly LogRecord[]) => logs.filter(l => l.event === 'calibrate' && (l.agentType !== undefined || l.reason === 'unshared' || l.reason === 'unshared-end'))

// one zero-read observation of type `type` in each project, each with its own id and time
const oneEach = (type: string) => PROJECTS.map((project, i) => ({ project, type, seen: [{ id: `${type}-${i}`, at: T0 + i, zero: true }] }))
const marked = (project: string, type: string) => ({ project, type, seen: [{ id: `${project}-a`, at: T0, zero: true }, { id: `${project}-b`, at: T0, zero: true }] })

/** a ping of helper `h` (type `type`) launched at the core's project, its first step's result `usage` */
function result(start: CoreState, project: string, type: string, usage: Usage) {
  const t = run(start, T0 + DUE, [typed('h', T0, type)], project)
  expect(t.launches).toHaveLength(1)
  let s = launched(t.state, { key: t.launches[0]!.key, pingId: 'p', at: T0 + DUE, config: cfg }).state
  s = stepStarted(s, { pingId: 'p', index: 0, at: T0 + DUE + 1000 }).state
  return stepFinished(s, { pingId: 'p', index: 0, at: T0 + DUE + 2000, usage, serverToolUses: 0, config: cfg })
}

for (const [name, usage] of [['zero-read', REWRITTEN], ['reused', REUSED]] as const) {
  for (const project of PROJECTS) {
    test(`B1: a ${name} result in ${project} goes to that project's entry alone, with every project holding one of the type`, () => {
      const others = [...oneEach('x'), ...oneEach('y')]
      const r = result(initialState('s', calibration({ unshared: sorted(others) })), project, 'x', usage)
      const mine = others.find(e => e.project === project && e.type === 'x')!
      const expected = others.map(e => (e === mine ? { ...e, seen: [...e.seen, { id: 'p', at: T0 + DUE + 2000, zero: usage === REWRITTEN }] } : e))
      expect(r.state.calibration.unshared).toEqual(sorted(expected))
    })

    test(`B1: a ${name} result in ${project} starts that project's entry when only the other projects hold one`, () => {
      const others = oneEach('x').filter(e => e.project !== project)
      const r = result(initialState('s', calibration({ unshared: sorted(others) })), project, 'x', usage)
      expect(r.state.calibration.unshared).toEqual(sorted([...others, { project, type: 'x', seen: [{ id: 'p', at: T0 + DUE + 2000, zero: usage === REWRITTEN }] }]))
    })
  }
}

for (const project of PROJECTS) {
  test(`B2 B3: in ${project}, rule 6 and the status count act on the mark for ${project} alone`, () => {
    // every other project marks x
    const elsewhere = PROJECTS.filter(p => p !== project).map(p => marked(p, 'x'))
    const t = run(initialState('s', calibration({ unshared: sorted(elsewhere) })), T0 + DUE, [typed('h', T0, 'x')], project)
    expect(t.launches).toHaveLength(1)
    expect(t.logs.filter(l => l.event === 'stop' && l.reason === 'unshared')).toEqual([])
    const warm: CoreState = { ...t.state, helpers: Object.assign(Object.create(null), { h: { ...t.state.helpers.h!, warm: true, base: T0 + DUE } }) }
    expect(warmCount(warm, { now: T0 + DUE + 1000, agents: [typed('h', T0 + DUE, 'x')], config: cfg })).toBe(1)

    // and with its own mark too, the helper is held and left out of the count
    const all = sorted([...elsewhere, marked(project, 'x')])
    const held = run(initialState('s', calibration({ unshared: all })), T0 + DUE, [typed('h', T0, 'x')], project)
    expect(held.launches).toEqual([])
    expect(held.logs.filter(l => l.event === 'stop' && l.reason === 'unshared').map(l => l.helper)).toEqual(['h'])
    const heldWarm: CoreState = { ...held.state, helpers: Object.assign(Object.create(null), { h: { ...held.state.helpers.h!, warm: true, base: T0 + DUE } }) }
    expect(warmCount(heldWarm, { now: T0 + DUE + 1000, agents: [typed('h', T0 + DUE, 'x')], config: cfg })).toBe(0)
  })

  for (const other of PROJECTS.filter(p => p !== project)) {
    test(`B2 B3: a mark for ${other} alone does not act in ${project}`, () => {
      const t = run(initialState('s', calibration({ unshared: [marked(other, 'x')] })), T0 + DUE, [typed('h', T0, 'x')], project)
      expect(t.launches).toHaveLength(1)
      const warm: CoreState = { ...t.state, helpers: Object.assign(Object.create(null), { h: { ...t.state.helpers.h!, warm: true, base: T0 + DUE } }) }
      expect(warmCount(warm, { now: T0 + DUE + 1000, agents: [typed('h', T0 + DUE, 'x')], config: cfg })).toBe(1)
    })
  }
}

for (const project of PROJECTS) {
  test(`B9: in ${project}, a result that ends a mark logs no line; the ticks before and after it do`, () => {
    // every project holds one zero-read observation of x: none is marked
    let s = initialState('s', calibration({ unshared: sorted(oneEach('x')) }))
    const t = run(s, T0 + DUE, [typed('h', T0, 'x')], project)
    expect(t.launches).toHaveLength(1)
    expect(typeLines(t.logs)).toEqual([])
    s = launched(t.state, { key: t.launches[0]!.key, pingId: 'p1', at: T0 + DUE, config: cfg }).state
    // while the ping is in flight another session's observation marks x for this project
    const extra = { project, type: 'x', seen: [{ id: 'other-session', at: T0 + DUE + 500, zero: true }] }
    s = { ...s, calibration: { ...s.calibration, unshared: mergeUnshared(s.calibration.unshared, [extra], { now: T0 + DUE + 1000, config: cfg }) } }
    const marks = run(s, T0 + DUE + 1000, [typed('h', T0, 'x')], project)
    expect(typeLines(marks.logs).map(l => [l.agentType, l.reason, l.at])).toEqual([['x', 'unshared', T0 + DUE + 1000]])
    // the ping's reused result ends the mark: no line at the result
    s = stepStarted(marks.state, { pingId: 'p1', index: 0, at: T0 + DUE + 2000 }).state
    const ends = stepFinished(s, { pingId: 'p1', index: 0, at: T0 + DUE + 3000, usage: REUSED, serverToolUses: 0, config: cfg })
    expect(ends.logs.filter(l => l.event === 'ping').map(l => l.outcome)).toEqual(['reused'])
    expect(ends.state.calibration.unshared?.find(e => e.project === project)?.seen.map(o => o.zero)).toEqual([true, false])
    expect(typeLines(ends.logs)).toEqual([])
    const ended = run(ends.state, T0 + DUE + 5000, [typed('h', T0, 'x')], project)
    expect(typeLines(ended.logs).map(l => [l.agentType, l.reason, l.at])).toEqual([['x', 'unshared-end', T0 + DUE + 5000]])
    // the other projects' entries are as they were
    expect(ended.state.calibration.unshared?.filter(e => e.project !== project)).toEqual(sorted(oneEach('x')).filter(e => e.project !== project))
  })
}

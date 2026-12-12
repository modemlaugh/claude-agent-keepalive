// a helper's pings count only in the project the core first saw it in
// (docs/design.md, Calibration, "Unshared agent types": `HelperState.project`,
// `PingState.helperProject`).
import { test, expect } from 'claude-code/testing'
import { initialState, tick, launched, stepStarted, stepFinished, pingEnded } from '../hooks/core'
import type { AgentView, CoreState, LogRecord, Usage } from '../hooks/core'
import { calibration, config, helper, T0, DUE, REWRITTEN, REUSED } from './core-fixtures'

const cfg = config()
const A = '/projects/app'
const B = '/projects/app-2'
const typed = (id: string, at: number, type = 'x'): AgentView => ({ ...helper(id, at), type })
const run = (s: CoreState, now: number, agents: AgentView[], project?: string) => tick(s, { now, agents, depthLimit: 5, config: cfg, project })
const typeLines = (logs: readonly LogRecord[]) => logs.filter(l => l.event === 'calibrate' && (l.agentType !== undefined || l.reason === 'unshared' || l.reason === 'unshared-end'))

/** the ping `key` reported launched as `pingId` at `at`, its first step's result `usage` a second later, then its end */
function whole(s: CoreState, key: string, pingId: string, at: number, usage: Usage) {
  let st = launched(s, { key, pingId, at, config: cfg }).state
  st = stepStarted(st, { pingId, index: 0, at: at + 1000 }).state
  const f = stepFinished(st, { pingId, index: 0, at: at + 2000, usage, serverToolUses: 0, config: cfg })
  return { state: pingEnded(f.state, { pingId, status: 'completed', at: at + 3000, config: cfg }).state, logs: f.logs }
}

for (const [name, usage] of [['zero-read', REWRITTEN], ['reused', REUSED]] as const) {
  test(`a helper first seen in ${A}, pinged after a /cd to ${B}: its ${name} result adds no observation`, () => {
    let s = run(initialState('s', calibration()), T0 + 5000, [typed('h', T0)], A).state
    expect(s.helpers.h!.project).toBe(A)
    const moved = run(s, T0 + DUE, [typed('h', T0)], B)
    expect(moved.launches.map(l => l.helperId)).toEqual(['h'])
    const ping = Object.values(moved.state.pings)[0]!
    expect([ping.project, ping.helperProject]).toEqual([B, A])
    const r = whole(moved.state, moved.launches[0]!.key, 'p', T0 + DUE, usage)
    expect(r.logs.filter(l => l.event === 'ping').map(l => l.outcome)).toEqual([usage === REUSED ? 'reused' : 'rewritten'])
    expect(r.state.calibration.unshared ?? []).toEqual([])
    // the rest of the result still counts: a reuse warms the helper
    expect(r.state.helpers.h!.warm).toBe(usage === REUSED)
  })

  test(`a helper first seen in ${A}, pinged back in ${A} after a /cd to ${B} and back: its ${name} result counts in ${A}`, () => {
    let s = run(initialState('s', calibration()), T0 + 5000, [typed('h', T0)], A).state
    s = run(s, T0 + 10000, [typed('h', T0)], B).state
    expect(s.helpers.h!.project).toBe(A)
    const back = run(s, T0 + DUE, [typed('h', T0)], A)
    expect(back.launches.map(l => l.helperId)).toEqual(['h'])
    const r = whole(back.state, back.launches[0]!.key, 'p', T0 + DUE, usage)
    expect(r.state.calibration.unshared).toEqual([{ project: A, type: 'x', seen: [{ id: 'p', at: T0 + DUE + 2000, zero: usage === REWRITTEN }] }])
  })

  test(`a helper first seen while the core had no project adds no ${name} observation, in any generation`, () => {
    let s = run(initialState('s', calibration()), T0 + 5000, [typed('h', T0)]).state
    expect(s.helpers.h!.project).toBeUndefined()
    const t = run(s, T0 + DUE, [typed('h', T0)], A)
    expect(t.state.project).toBe(A)
    expect(Object.values(t.state.pings)[0]!.helperProject).toBeUndefined()
    let r = whole(t.state, t.launches[0]!.key, 'p1', T0 + DUE, usage)
    expect(r.state.calibration.unshared ?? []).toEqual([])
    // a new generation of the same helper keeps the project it had when first seen: none
    const gen = T0 + DUE + 60_000
    const next = run(r.state, gen + DUE, [typed('h', gen)], A)
    expect(next.state.helpers.h!.gen).toBe(gen)
    expect(next.launches.map(l => l.helperId)).toEqual(['h'])
    r = whole(next.state, next.launches[0]!.key, 'p2', gen + DUE, usage)
    expect(r.state.calibration.unshared ?? []).toEqual([])
  })
}

test(`a helper keeps the project it was first seen in across its generations; a helper first seen in ${B} counts there`, () => {
  let s = run(initialState('s', calibration()), T0 + 5000, [typed('h', T0)], A).state
  // the session moves to B; h starts a new generation there, and k is first seen there
  const gen = T0 + 60_000
  s = run(s, gen + 5000, [typed('h', gen), typed('k', gen)], B).state
  expect([s.helpers.h!.gen, s.helpers.h!.project, s.helpers.k!.project]).toEqual([gen, A, B])
  const t = run(s, gen + DUE, [typed('h', gen), typed('k', gen)], B)
  expect(t.launches.map(l => l.helperId)).toEqual(['h', 'k'])
  const [kh, kk] = t.launches.map(l => l.key)
  let r = whole(t.state, kh!, 'ph', gen + DUE, REWRITTEN)
  r = whole(r.state, kk!, 'pk', gen + DUE, REWRITTEN)
  expect(r.state.calibration.unshared).toEqual([{ project: B, type: 'x', seen: [{ id: 'pk', at: gen + DUE + 2000, zero: true }] }])
})

test('two helpers first seen before a /cd do not mark their type for the new project; a helper of the new project keeps its pings', () => {
  let s = run(initialState('s', calibration()), T0 + 5000, [typed('h1', T0, 'reviewer'), typed('h2', T0, 'reviewer')], A).state
  const moved = run(s, T0 + DUE, [typed('h1', T0, 'reviewer'), typed('h2', T0, 'reviewer')], B)
  expect(moved.launches.map(l => l.helperId)).toEqual(['h1', 'h2'])
  s = whole(moved.state, moved.launches[0]!.key, 'p1', T0 + DUE, REWRITTEN).state
  s = whole(s, moved.launches[1]!.key, 'p2', T0 + DUE, REWRITTEN).state
  expect(s.calibration.unshared ?? []).toEqual([])
  const h3 = typed('h3', T0 + 60_000, 'reviewer')
  const later = run(s, T0 + 60_000 + DUE, [h3], B)
  expect(later.launches.map(l => l.helperId)).toEqual(['h3'])
  expect(typeLines(later.logs)).toEqual([])
})

test('a reused ping whose helper left the list counts in the project its helper was first seen in, when that is its own', () => {
  const s = run(initialState('s', calibration()), T0 + DUE, [typed('h', T0)], A)
  expect(s.launches).toHaveLength(1)
  // h leaves the list: its state is dropped, the ping keeps the helper's project
  const gone = run(s.state, T0 + DUE + 5000, [], A)
  expect(gone.state.helpers.h).toBeUndefined()
  const r = whole(gone.state, s.launches[0]!.key, 'p', T0 + DUE + 5000, REUSED)
  expect(r.state.calibration.unshared).toEqual([{ project: A, type: 'x', seen: [{ id: 'p', at: T0 + DUE + 7000, zero: false }] }])
})

test('a reused ping launched after a /cd, whose helper then left the list, adds no observation', () => {
  let s = run(initialState('s', calibration()), T0 + 5000, [typed('h', T0)], A).state
  const moved = run(s, T0 + DUE, [typed('h', T0)], B)
  s = run(moved.state, T0 + DUE + 5000, [], B).state
  expect(s.helpers.h).toBeUndefined()
  expect(whole(s, moved.launches[0]!.key, 'p', T0 + DUE + 5000, REUSED).state.calibration.unshared ?? []).toEqual([])
})

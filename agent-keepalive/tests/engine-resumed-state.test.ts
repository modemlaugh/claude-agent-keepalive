// a state left in $.state that does not match the type contract is not a core
// state (docs/design.md, Edge cases, "The wiring"): the session starts afresh,
// with the stored calibration, and its helpers are pinged. One that matches is
// resumed, whatever its optional fields.
import { test, expect } from 'claude-code/testing'
import type { CoreState, HelperState, PingState } from '../types'
import { initialState } from '../hooks/core'
import { calibration } from './core-fixtures'
import { session, row, at, statusLine, callsOf, coreState, logOf, SESSION, T0 } from './engine-harness'
import type { Kept } from './engine-harness'

const stored = calibration({ pingAfterMs: 260000 })
const helper: HelperState = { id: 'h', gen: T0, base: T0, spent: 12, pings: 2, warm: true, logged: [] }
const ping: PingState = { id: 'old', helperId: 'h', gen: T0, base: T0, launchAt: T0, latenessMs: 0 }
function valid(): CoreState {
  return { ...initialState(SESSION), helpers: { h: { ...helper, logged: [] } }, pings: { old: { ...ping } }, backoffUntil: T0 + 280000, backoffMs: 10000 }
}
function kept(value: unknown): Kept {
  return { state: new Map([['agent-keepalive/core/', { value, version: 1 }]]), files: new Map(), store: new Map([['calibration-from', stored]]), agents: [], now: null }
}
type Bad = { name: string; change: (s: Record<string, any>) => void }
const cases: Bad[] = []
const required = {
  helper: { id: 7, gen: 'x', base: null, spent: 'x', pings: false, warm: 1, logged: [1] },
  ping: { id: 7, helperId: false, gen: 'x', base: null, launchAt: 'x', latenessMs: false },
}
for (const [kind, fields] of Object.entries(required)) {
  const container = kind === 'helper' ? 'helpers' : 'pings'
  const key = kind === 'helper' ? 'h' : 'old'
  cases.push({ name: `${kind} null`, change: s => { s[container][key] = null } })
  for (const [field, bad] of Object.entries(fields)) {
    cases.push({ name: `${kind}.${field} missing`, change: s => { delete s[container][key][field] } })
    cases.push({ name: `${kind}.${field} wrong type`, change: s => { s[container][key][field] = bad } })
  }
}
for (const [container, key, fields] of [
  ['helpers', 'h', { type: 1, project: 1, model: 1, ttl: '2h', prefix: Infinity, mark: 'other', logged: 'x', gen: NaN, base: Infinity, spent: -Infinity, pings: NaN }],
  ['pings', 'old', { type: 1, project: 1, helperProject: 1, model: 1, ttl: '2h', pendingTool: null, gen: NaN, base: Infinity, launchAt: -Infinity, latenessMs: NaN }],
] as const) {
  for (const [field, bad] of Object.entries(fields)) cases.push({ name: `${container}.${field} invalid`, change: s => { s[container][key][field] = bad } })
}
for (const bad of [{}, { name: 1 }, { name: 'Bash', timeoutMs: 'x' }, { name: 'Bash', timeoutMs: Infinity }, { name: 'Bash', background: 1 }]) {
  cases.push({ name: `pendingTool ${JSON.stringify(bad)}`, change: s => { s.pings.old.pendingTool = bad } })
}
for (const field of ['helpers', 'pings']) cases.push({ name: `${field} array`, change: s => { s[field] = [] } })
for (const field of ['backoffUntil', 'backoffMs']) {
  cases.push({ name: `${field} missing`, change: s => { delete s[field] } })
  for (const bad of ['x', NaN, Infinity, -Infinity]) cases.push({ name: `${field} ${String(bad)}`, change: s => { s[field] = bad } })
}
for (const [field, bad] of [['lastTickAt', 'x'], ['lastTickAt', Infinity], ['project', 1]] as const) cases.push({ name: `${field} ${bad}`, change: s => { s[field] = bad } })

for (const container of ['helpers', 'pings']) {
  const key = container === 'helpers' ? 'h' : 'old'
  cases.push({ name: `${container} key differs from id`, change: s => { s[container][key].id = 'other' } })
}
for (const v of [1, 3]) cases.push({ name: `v ${v}`, change: s => { s.v = v } })
cases.push({ name: 'calibration null', change: s => { s.calibration = null } })
cases.push({ name: 'calibration.pingAfterMs missing', change: s => { delete s.calibration.pingAfterMs } })
for (const field of ['delays', 'lateness']) {
  for (const bad of ['x', [1, Infinity]]) {
    cases.push({ name: `calibration.${field} ${JSON.stringify(bad)}`, change: s => { s.calibration[field] = bad } })
  }
}

for (const { name, change } of cases) {
  test(`malformed resumed ${name} starts afresh and keeps pinging and drawing`, async ($, on) => {
    const value = valid()
    change(value)
    const w = await session($, on, { kept: kept(value), agents: [row('h')] })
    expect(coreState(w)).toEqual(initialState(SESSION, stored))
    expect(await statusLine($, w, 'base')).toBe('base')
    await at(w, 270000)
    expect(callsOf(w, 'h')).toHaveLength(1)
    expect(await statusLine($, w, 'base')).toBe('base ☀️1')
  })
}

for (const optional of ['none', 'all', 'undefined']) {
  test(`well-formed resumed state with ${optional} optional fields keeps its generations and back-off`, async ($, on) => {
    const value = valid()
    if (optional === 'all') {
      Object.assign(value.helpers.h!, { type: 'general-purpose', project: '/projects/demo', model: 'model', ttl: '5m', prefix: 10000, mark: 'suspended', logged: ['future-reason'] })
      Object.assign(value.pings.old!, { project: '/projects/demo', helperProject: '/projects/demo', type: 'general-purpose', model: 'model', ttl: '1h', pendingTool: { name: 'Bash', timeoutMs: 1000, background: false } })
      Object.assign(value, { project: '/projects/demo', lastTickAt: T0, firstSeen: {}, unsharedMarked: [] })
    } else if (optional === 'undefined') {
      Object.assign(value.helpers.h!, { type: undefined, project: undefined, model: undefined, ttl: undefined, prefix: undefined, mark: undefined })
      Object.assign(value.pings.old!, { project: undefined, helperProject: undefined, type: undefined, model: undefined, ttl: undefined, pendingTool: { name: 'Bash', timeoutMs: undefined, background: undefined } })
      Object.assign(value, { project: undefined, lastTickAt: undefined })
    }
    const w = await session($, on, { kept: kept(value), agents: [row('h')] })
    expect(coreState(w)).toEqual(value)
    await at(w, 5000)
    const state = coreState(w) as CoreState
    expect(state.helpers.h!.spent).toBe(12)
    expect(state.helpers.h!.pings).toBe(2)
    expect(state.helpers.h!.base).toBe(T0)
    expect(state.pings).toEqual({})
    expect(state.backoffUntil).toBe(T0 + 280000)
    expect(state.backoffMs).toBe(10000)
    expect(logOf(w, SESSION).filter(l => l.ping === 'old').map(l => l.reason)).toEqual(['reload'])
    await at(w, 270000)
    expect(callsOf(w, 'h')).toHaveLength(0)
  })
}

for (const mark of ['cold', 'exhausted', 'suspended'] as const) {
  test(`well-formed resumed state with ${mark} mark keeps its generation and back-off`, async ($, on) => {
    const value = valid()
    value.helpers.h!.mark = mark
    const w = await session($, on, { kept: kept(value), agents: [row('h')] })
    expect(coreState(w)).toEqual(value)
    await at(w, 5000)
    const state = coreState(w) as CoreState
    expect(state.helpers.h!.mark).toBe(mark)
    expect(state.helpers.h!.spent).toBe(12)
    expect(state.backoffUntil).toBe(T0 + 280000)
    expect(state.backoffMs).toBe(10000)
  })
}

const LISTS: [string, (s: Record<string, any>) => void][] = [
  ['a malformed firstSeen', s => { s.firstSeen = 7 }],
  ['a malformed unsharedMarked', s => { s.unsharedMarked = 7 }],
  ['a malformed calibration.unshared', s => { s.calibration.unshared = 7 }],
  ['a field that the contract does not name', s => { s.later = 1; s.helpers.h.later = 1; s.pings.old.later = 1 }],
]
for (const [name, change] of LISTS) {
  test(`${name} does not stop a state from being resumed`, async ($, on) => {
    const value = valid()
    change(value)
    const w = await session($, on, { kept: kept(value), agents: [row('h')] })
    await at(w, 5000)
    expect((coreState(w) as CoreState).helpers.h!.spent).toBe(12)
    expect((coreState(w) as CoreState).backoffMs).toBe(10000)
    expect(logOf(w, SESSION).filter(l => l.ping === 'old').map(l => l.reason)).toEqual(['reload'])
  })
}

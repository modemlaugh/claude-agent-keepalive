// the per-project rules of the unshared marks through the wiring, with several
// projects at once and with project names that share a prefix: other
// projects' entries survive the merges at session start, at the tick and at
// the save; no line when a result reaches the core; a mark learned from the
// store gives its line at the tick (docs/design.md, Calibration, "Unshared
// agent types"; Edge cases, The wiring).
import { test, expect } from 'claude-code/testing'
import type { CoreState, LogRecord, UnsharedEntry } from '../types'
import { calibration } from './core-fixtures'
import { acrossReload, session, at, row, coreState, logOf, answer, callsOf, release, T0 } from './engine-harness'
import type { World } from './engine-harness'

const state = (w: World) => coreState(w) as CoreState
const stored = (w: World) => (w.store.get('calibration-from') as CoreState['calibration'] | undefined)?.unshared
const byKey = (a: UnsharedEntry, b: UnsharedEntry) => (a.project < b.project ? -1 : a.project > b.project ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : 0)
const sorted = (list: UnsharedEntry[]) => [...list].sort(byKey)
const mark = (project: string, type: string, at = T0): UnsharedEntry => ({ project, type, seen: [{ id: `${project}-${type}-a`, at, zero: true }, { id: `${project}-${type}-b`, at, zero: true }] })
const half = (project: string, type: string, at = T0): UnsharedEntry => ({ project, type, seen: [{ id: `${project}-${type}-h`, at, zero: true }] })
// the lines about agent types in the session's log: time, reason, type
const typeLines = (w: World) => logOf(w, w.sessionId).filter((l: LogRecord) => l.event === 'calibrate' && (l.agentType !== undefined || l.reason === 'unshared' || l.reason === 'unshared-end')).map((l: LogRecord) => [l.at, l.reason, l.agentType])

// the session's project (the harness's), projects that share a prefix with it, and others
const HOME = '/projects/demo'
const NEAR = ['/projects/demo-2', '/projects/demo/sub', '/projects/dem', '/projects', '/projects/demo/', '/Projects/demo']
const FAR = ['/other', '/independent', '/archive/foreign', '/projects/b', '/work/demo']
// entries of every project but HOME, marked and not, of two types
const foreign = (at = T0) => sorted([...NEAR, ...FAR].flatMap(p => [mark(p, 'x', at), half(p, 'y', at)]))

test('B7: entries of other projects that another session stores after the start reach the core at the next tick, and stay in the store', async ($, on) => {
  const w = await session($, on, { agents: [] })
  await at(w, 5000)
  expect(state(w).project).toBe(HOME)
  w.store.set('calibration-from', calibration({ unshared: foreign() }))
  await at(w, 10000)
  expect(state(w).calibration.unshared).toEqual(foreign())
  expect(stored(w)).toEqual(foreign())
  // later, more of them, with the session's own project among them
  const zs = sorted([HOME, ...NEAR, ...FAR].map(p => half(p, 'z', T0 + 1)))
  const more = sorted([...foreign(), ...zs])
  w.store.set('calibration-from', calibration({ unshared: zs }))
  await at(w, 15000)
  expect(state(w).calibration.unshared).toEqual(more)
  await at(w, 20000)
  expect(stored(w)).toEqual(more)
})

for (const target of [...NEAR, ...FAR]) {
  test(`B7: after a /cd from ${HOME} to ${target}, the tick's import keeps the entries of every project`, async ($, on) => {
    const w = await session($, on, { agents: [] })
    await at(w, 5000)
    // another session stores the entries of every project, this one's too, as the session moves
    const all = sorted([...foreign(), mark(HOME, 'x'), half(HOME, 'y')])
    w.store.set('calibration-from', calibration({ unshared: all }))
    w.project = target
    await at(w, 10000)
    expect(state(w).project).toBe(target)
    expect(state(w).calibration.unshared).toEqual(all)
    expect(stored(w)).toEqual(all)
  })

  test(`B7: the first tick after a /cd to ${target} holds a type that another session marked for ${target} meanwhile`, async ($, on) => {
    const w = await session($, on, { agents: [row('h', { type: 'x' })] })
    await at(w, 265000)
    expect(callsOf(w, 'h')).toHaveLength(0)
    w.store.set('calibration-from', calibration({ unshared: [mark(target, 'x')] }))
    w.project = target
    await at(w, 270000)
    expect(callsOf(w, 'h')).toHaveLength(0)
    expect(logOf(w, w.sessionId).filter((l: LogRecord) => l.event === 'stop' && l.reason === 'unshared').map((l: LogRecord) => [l.at, l.helper])).toEqual([[T0 + 270000, 'h']])
  })
}

test('B7: a fresh start keeps the stored entries of every project', async ($, on) => {
  const all = sorted([...foreign(), mark(HOME, 'x')])
  const w = await session($, on, { agents: [], store: { 'calibration-from': calibration({ unshared: all }) } })
  expect(state(w).calibration.unshared).toEqual(all)
  await at(w, 5000)
  expect(state(w).calibration.unshared).toEqual(all)
  expect(stored(w)).toEqual(all)
})

// the resumed core holds some projects' entries, the store others' (a stale
// write of another session took them out of it): the start merges both.
const resumedOnly = sorted([mark(HOME, 'x'), ...NEAR.slice(0, 3).map(p => mark(p, 'x'))])
const storedOnly = sorted([half(HOME, 'y'), ...NEAR.slice(3).map(p => mark(p, 'x')), ...FAR.map(p => half(p, 'y'))])
acrossReload('B7: a resumed start keeps the entries of every project, from the resumed state and from the store', {}, async ($, on, kept) => {
  const w = await session($, on, { kept, store: { 'calibration-from': calibration({ unshared: resumedOnly }) } })
  await at(w, 5000)
  expect(state(w).project).toBe(HOME)
  expect(state(w).calibration.unshared).toEqual(resumedOnly)
  w.store.set('calibration-from', calibration({ unshared: storedOnly }))
  return w
}, async ($, on, kept) => {
  const w = await session($, on, { kept })
  const both = sorted([...resumedOnly, ...storedOnly])
  expect(state(w).calibration.unshared).toEqual(both)
  expect(stored(w)).toEqual(both)
  await at(w, 10000)
  expect(state(w).calibration.unshared).toEqual(both)
})

// the same after a /cd: the resumed core's project is one of the near ones
acrossReload('B7: a resumed start after a /cd keeps the entries of every project', {}, async ($, on, kept) => {
  const w = await session($, on, { kept, store: { 'calibration-from': calibration({ unshared: resumedOnly }) } })
  w.project = '/projects/demo-2'
  await at(w, 5000)
  expect(state(w).project).toBe('/projects/demo-2')
  w.store.set('calibration-from', calibration({ unshared: storedOnly }))
  return w
}, async ($, on, kept) => {
  const w = await session($, on, { kept })
  expect(state(w).calibration.unshared).toEqual(sorted([...resumedOnly, ...storedOnly]))
})

test('B9: through the wiring, a result that ends a mark logs no line; the next tick does', async ($, on) => {
  // x holds one zero-read observation here and in every near project
  const start = sorted([half(HOME, 'x'), ...NEAR.map(p => half(p, 'x'))])
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('h', { type: 'x' })], storedCalibration: calibration({ unshared: start }) })
  answer(w, 'h', 'held')
  await at(w, 270000)
  expect(callsOf(w, 'h')).toHaveLength(1)
  // another session's second zero-read observation marks x here, and in each near project
  w.store.set('calibration-from', calibration({ unshared: sorted([...start, ...[HOME, ...NEAR].map(p => ({ project: p, type: 'x', seen: [{ id: `${p}-second`, at: T0 + 1, zero: true }] }))]) }))
  await at(w, 275000)
  expect(typeLines(w)).toEqual([[T0 + 275000, 'unshared', 'x']])
  // the ping's reused result ends the mark here
  await release(w, 'h')
  expect(state(w).calibration.unshared?.find(e => e.project === HOME)?.seen.map(o => o.zero)).toEqual([true, false])
  expect(typeLines(w)).toEqual([[T0 + 275000, 'unshared', 'x']])
  await at(w, 280000)
  expect(typeLines(w)).toEqual([[T0 + 275000, 'unshared', 'x'], [T0 + 280000, 'unshared-end', 'x']])
})

test('B10: a mark that another session stores after the start logs its line at the next tick; its end, and a /cd, too', async ($, on) => {
  const w = await session($, on, { agents: [] })
  await at(w, 5000)
  await at(w, 10000)
  // marks for this project's x, for the near projects' x and y, and a half entry for this project's w
  w.store.set('calibration-from', calibration({ unshared: sorted([mark(HOME, 'x'), half(HOME, 'w'), ...NEAR.map(p => mark(p, 'y')), ...NEAR.map(p => mark(p, 'x'))]) }))
  await at(w, 15000)
  expect(typeLines(w)).toEqual([[T0 + 15000, 'unshared', 'x']])
  await at(w, 20000)
  expect(typeLines(w)).toEqual([[T0 + 15000, 'unshared', 'x']])
  // another session's reused observation of x here ends the mark
  w.store.set('calibration-from', calibration({ unshared: [{ project: HOME, type: 'x', seen: [{ id: 'reused', at: T0 + 1, zero: false }] }] }))
  await at(w, 25000)
  expect(typeLines(w)).toEqual([[T0 + 15000, 'unshared', 'x'], [T0 + 25000, 'unshared-end', 'x']])
  // a /cd to a near project, whose marks the core already holds, and one it learns at the same tick
  w.store.set('calibration-from', calibration({ unshared: [mark('/projects/demo-2', 'q')] }))
  w.project = '/projects/demo-2'
  await at(w, 30000)
  expect(typeLines(w).slice(2)).toEqual([[T0 + 30000, 'unshared', 'q'], [T0 + 30000, 'unshared', 'x'], [T0 + 30000, 'unshared', 'y']])
})

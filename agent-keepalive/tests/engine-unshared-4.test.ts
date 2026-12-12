// probes of round 4 of the review of #28 (candidate 3f0afaf). each test states
// what the design or the issue's ruling says; a pass means the candidate holds it.
//
// U28-r4-1: a reused ping's result that the core learns after a later result
// (its events were held while its spawn had not answered) changes the entry
// without moving its `at` (3b5aad3: "the later of its value and the time of
// the ping's first-step result"). The entry's older version, saved before, has
// the same `at`, and the merge keeps "at an equal `at`, the larger count and
// the later mark" (24d56e4): the next save writes the older count and mark
// back, and the next tick's import brings them into the session again. Design,
// Calibration: "the latest thing learned about a type decides, so a reset is
// never undone by an older count"; the ruling: "a type is marked only after
// maxUnsharedPings (2) such pings in a row".
import { expect, test } from 'claude-code/testing'
import type { TurnUsage } from 'claude-code'
import { SECOND, SESSION, T0, at, coreState, logOf, pingOf, report, row, session, spawnsOf, step } from './engine-harness'
import type { CoreState, LogRecord } from '../types'

const ZERO_READ: TurnUsage = { model: 'claude-opus-5-5', cache_read_input_tokens: 0, cache_creation_input_tokens: 100_000, input_tokens: 0, output_tokens: 1 }
const unsharedOf = (w: Parameters<typeof spawnsOf>[0]) => (coreState(w) as CoreState).calibration.unshared

// three general-purpose helpers wait; each spawn answers 8 s after it is
// asked, and a tick lists the fork in between (the kit's way to own a ping's
// events before its spawn answers).
//   z: due at 270 s, its spawn answers at 278 s; its first step at 279 s reads nothing.
//   a: due at 280 s, answers at 288 s; its first step at 292 s reads nothing.
//   b: due at 285 s, listed at the 290 s tick, answers at 293 s; its first step at
//      291 s reuses the prefix, and is held until the spawn answers.
// in the order of the results' times: zero, reused, zero (no two in a row).
// in the order the core learns them: zero, zero (a mark), reused (the mark dropped).
test('U28-r4-1a: a held reuse learned after a mark drops the mark for good (one session)', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true,
    agents: [row('z'), row('a', { at: T0 + 10 * SECOND }), row('b', { at: T0 + 15 * SECOND })],
    spawnAnswerMs: 8 * SECOND,
  })
  await at(w, 279 * SECOND)
  const z = pingOf(w, 'z')
  w.usage.set(z, ZERO_READ)
  await step($, z, 0)
  await report($, w, z)
  await at(w, 291 * SECOND)
  const a = pingOf(w, 'a')
  const b = pingOf(w, 'b')
  // b's first step: the spawn has not answered, so its step and result are held
  await step($, b, 0)
  await at(w, 292 * SECOND)
  w.usage.set(a, ZERO_READ)
  await step($, a, 0)
  await report($, w, a)
  const afterA = JSON.stringify(unsharedOf(w))
  // b's spawn answers at 293 s: its held step and result reach the core
  await at(w, 294 * SECOND)
  // Inspect the reuse before its report and the next tick.
  const afterB = unsharedOf(w)
  const afterBText = JSON.stringify(afterB)
  const bLine = JSON.stringify(logOf(w, SESSION).filter((one: LogRecord) => one.event === 'ping' && one.ping === b))
  // control: the core took the reuse in, and dropped the mark
  expect(afterB?.[0]?.seen.some(o => !o.zero), `after a: ${afterA}; after b: ${afterBText}; b's line: ${bLine}`).toBe(true)
  expect(afterB?.[0]?.seen.every(o => o.zero), `after a: ${afterA}; after b: ${afterBText}`).toBe(false)
  await report($, w, b)
  const afterReport = JSON.stringify(unsharedOf(w))
  // the next tick, and a new helper of the type that waits
  await at(w, 296 * SECOND)
  const afterTick = JSON.stringify(unsharedOf(w))
  const store = JSON.stringify((w.store.get('calibration') as { unshared?: unknown }).unshared)
  w.agents.push(row('d', { at: T0 + 296 * SECOND }))
  await at(w, (296 + 280) * SECOND)
  const stops = logOf(w, SESSION).filter((one: LogRecord) => one.event === 'stop' && one.reason === 'unshared' && one.helper === 'd')
  const detail = `after a: ${afterA}; after b: ${afterBText}; after b's report: ${afterReport}; after the next tick: ${afterTick}; store: ${store}; d's stops: ${JSON.stringify(stops)}`
  expect(spawnsOf(w, 'd').length, detail).toBe(1)
})

// the same cause across sessions: another session marked the type at 292 s and
// saved it; this session's held reuse (result at 291 s) reaches the core after
// the import, and drops the mark, at the mark's own `at`. design, The wiring:
// "a reset or a mark that another session saved before this result counts
// before it, in the order of the results"; here the result counts after the
// mark, in the order the core learns them, and before it in the results' times.
test('U28-r4-1b: a held reuse learned after another session\'s saved mark drops it for good', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('b', { at: T0 + 15 * SECOND })], spawnAnswerMs: 8 * SECOND })
  await at(w, 291 * SECOND)
  const b = pingOf(w, 'b')
  await step($, b, 0)
  await at(w, 292 * SECOND)
  // another session's two zero-read results (280 s and 292 s): its mark, saved
  const stored = w.store.get('calibration') as { pingAfterMs: number; delays: number[]; lateness: number[] } | undefined
  const base = stored ?? { pingAfterMs: 270_000, delays: [], lateness: [] }
  w.store.set('calibration', { ...base, unshared: [{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'remote-z', at: T0 + 280 * SECOND, zero: true }, { id: 'remote-a', at: T0 + 292 * SECOND, zero: true }] }] })
  // b's spawn answers at 293 s: the import, then its held step and result
  await at(w, 294 * SECOND)
  // Inspect the reuse before its report and the next tick.
  const afterB = unsharedOf(w)
  const afterBText = JSON.stringify(afterB)
  const bLine = JSON.stringify(logOf(w, SESSION).filter((one: LogRecord) => one.event === 'ping' && one.ping === b))
  expect(afterB?.[0]?.seen.some(o => !o.zero), `${afterBText}; b's line: ${bLine}`).toBe(true)
  await report($, w, b)
  await at(w, 296 * SECOND)
  const afterTick = JSON.stringify(unsharedOf(w))
  const store = JSON.stringify((w.store.get('calibration') as { unshared?: unknown }).unshared)
  w.agents.push(row('d', { at: T0 + 296 * SECOND }))
  await at(w, (296 + 280) * SECOND)
  expect(spawnsOf(w, 'd').length, `after b: ${afterBText}; after the next tick: ${afterTick}; store: ${store}`).toBe(1)
})

import { acrossReload, stateOf } from './engine-harness'
import type { Kept } from './engine-harness'
import { calibration } from './core-fixtures'

class ReadFault extends Map<string, unknown> {
  fail = false
  override get(key: string): unknown {
    if (this.fail) throw new Error('injected read failure')
    return super.get(key)
  }
}
const marked = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'remote-1', at: T0, zero: true }, { id: 'remote-2', at: T0, zero: true }] }]
const steady = () => calibration({ lateness: Array(20).fill(0), unshared: marked })

acrossReload('failed session-start store read preserves resumed observations', {},
  async ($, on, kept) => {
    const store = new ReadFault()
    kept.store = store
    store.set('calibration', steady())
    const w = await session($, on, { kept, storedCalibration: steady() })
    store.fail = true
    return w
  },
  async ($, on, kept) => {
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual(marked)
    expect(w.storeSets).toEqual([])
  },
)

test('failed save read writes nothing and retries next tick', async ($, on) => {
  const store = new ReadFault()
  const kept: Kept = { state: new Map(), files: new Map(), store, agents: [], now: null, minted: 0 }
  const w = await session($, on, { helpersAfterFirstTick: true, kept, agents: [row('a')] })
  await at(w, 275000)
  const count = w.storeSets.length
  store.fail = true
  await step($, pingOf(w, 'a'), 0)
  expect(w.storeSets.length).toBe(count)
  expect((coreState(w) as CoreState).calibration.unshared?.[0]?.seen[0]?.zero).toBe(false)
  store.fail = false
  await at(w, 280000)
  expect(w.storeSets.length).toBeGreaterThan(count)
})

for (const field of ['pingAfterMs', 'unshared'] as const) test(`save repairs stale ${field} with unchanged local calibration`, async ($, on) => {
  const w = await session($, on, { store: { calibration: steady() } })
  await at(w, 5000)
  const stored = w.store.get('calibration') as ReturnType<typeof steady>
  w.store.set('calibration', { ...stored, [field]: field === 'pingAfterMs' ? 280000 : [{ project: '/projects/demo', type: 'x', seen: [{ id: 'remote-1', at: T0, zero: true }] }] })
  const count = w.storeSets.length
  await at(w, 10000)
  expect(w.storeSets.length).toBeGreaterThan(count)
  expect(w.store.get('calibration')).toEqual(stored)
})

test('tick expires individual observations and stored marks emit tick transitions', async ($, on) => {
  const forget = 2592000000
  const entries = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'older', at: T0 - forget + 5000, zero: true }, { id: 'newer', at: T0, zero: true }] }]
  const w = await session($, on, { storedCalibration: calibration({ unshared: entries }) })
  await at(w, 5000)
  expect((coreState(w) as CoreState).calibration.unshared).toEqual(entries)
  await at(w, 10000)
  expect((coreState(w) as CoreState).calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [entries[0]!.seen[1]!] }])
  expect(logOf(w, SESSION).filter(l => l.event === 'calibrate' && l.agentType === 'x').map(l => [l.at, l.reason])).toEqual([[T0 + 5000, 'unshared'], [T0 + 10000, 'unshared-end']])
})

for (const kind of ['handed', 'held'] as const) acrossReload(`one result delivered twice through ${kind} events counts once`, {},
  async ($, on, kept) => {
    const w = await session($, on, { helpersAfterFirstTick: true, kept, agents: [row('a')], pingStart: 'spawn' })
    await at(w, 275000)
    const id = pingOf(w, 'a')
    w.usage.set(id, ZERO_READ)
    await step($, id, 0)
    const obs = (coreState(w) as CoreState).calibration.unshared![0]!.seen[0]!
    // Resume a pending delivery against an observation already learned from
    // the store. Held events map on the next tick; handed events already map.
    const standing = stateOf(w, 'core')!
    const value = JSON.parse(JSON.stringify(standing.value)) as CoreState
    const ping = Object.values(value.pings).find(p => p.pingId === id)!
    ping.measured = false
    if (kind === 'held') delete ping.pingId
    w.state.set('agent-keepalive/core/', { value, version: standing.version + 1 })
    const held = stateOf(w, 'held')!
    const events = { session: SESSION, agents: { [id]: [{ kind: 'result', at: obs.at, index: 0, usage: ZERO_READ, serverToolUses: 0 }] } }
    w.state.set('agent-keepalive/held/', { value: events, version: held.version + 1 })
    return w
  },
  async ($, on, kept) => {
    const w = await session($, on, { kept })
    await at(w, 280000)
    expect((coreState(w) as CoreState).calibration.unshared![0]!.seen).toEqual([
      { id: 'ping-1', at: T0 + 275000, zero: true },
    ])
    expect(Object.values((coreState(w) as CoreState).pings).find(p => p.pingId === 'ping-1')?.measured).toBe(true)
    w.agents.push(row('b', { at: T0 + 280000 }))
    await at(w, 550000)
    expect(spawnsOf(w, 'b')).toHaveLength(1)
  },
)

import { runPing } from './engine-harness'
import { initialState } from '../hooks/core'
import { DUE, helper, wholePing, REWRITTEN } from './core-fixtures'
import type { Calibration } from '../types'

test('U28-1 reuse reset must persist for the next session', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a', { type: 'general-purpose' })], storedCalibration: calibration({
    unshared: [{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'seed', at: T0, zero: true }] }],
  }) })
  await at(w, 275000)
  await runPing($, w, pingOf(w, 'a'), 0)
  expect((coreState(w) as CoreState).calibration.unshared?.[0]?.seen.at(-1)?.zero).toBe(false)
  const stored = w.store.get('calibration') as Calibration
  const nextBase = T0 + 300000
  const next = wholePing(initialState('new', stored), nextBase + DUE,
    [{ ...helper('b', nextBase), type: 'general-purpose' }], 'next', nextBase + DUE + 1000, REWRITTEN)
  const observations = next.state.calibration.unshared?.[0]?.seen ?? []
  expect(observations.length === 2 && observations.every(o => o.zero)).toBe(false)
})

acrossReload('failed start read leaves even boundary-aged resumed observations unchanged', {},
  async ($, on, kept) => {
    const store = new ReadFault()
    const entries = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'boundary', at: T0 - 2592000000, zero: true }] }]
    store.set('calibration', calibration({ unshared: entries }))
    kept.store = store
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual(entries)
    store.fail = true
    return w
  },
  async ($, on, kept) => {
    // Reload after a pause, before any new tick. A failed read itself must
    // leave the resumed observations alone; the next tick owns expiry.
    kept.now! += 1
    const before = (kept.state.get('agent-keepalive/core/')!.value as CoreState).calibration.unshared
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual(before)
    await at(w, 5001)
    expect((coreState(w) as CoreState).calibration.unshared).toEqual([])
  },
)

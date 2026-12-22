// U28c-1 (review of #28 at 229d03b): a `reused` ping sets its type's count back
// to 0 in the session, but the store's merge takes the larger count, so the
// stored count never goes down. The next session starts from it, and one
// zero-read ping marks the type: here `general-purpose`, the default type, after
// the pings zero-read (session 1), reused (session 1), zero-read (session 2),
// which are not two zero-read pings in a row.
import { expect, test } from 'claude-code/testing'
import { T0, SECOND, ZERO_READ, acrossReload, answer, at, callsOf, coreState, emptyReply, logOf, row, session, statusLine } from './engine-harness'
import type { CoreState, LogRecord } from '../types'

const stored = (w: { store: Map<string, unknown> }) => (w.store.get('calibration-from') as { unshared?: unknown } | undefined)?.unshared

test('U28c-1a: after zero-read then reused in one session, the store keeps the count the reset took back', async ($, on) => {
  // two general-purpose helpers waiting since T0: both are pinged at 270 s
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a'), row('b')] })
  answer(w, 'a', emptyReply(ZERO_READ)) // zero-read, in time; b's is reused
  await at(w, 290 * SECOND)
  const own = (coreState(w) as CoreState).calibration.unshared
  expect(own).toEqual([{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'a@1270000', at: 1_270_000, zero: true }, { id: 'b@1270000', at: 1_270_000, zero: false }] }])
  // the design: "a `reused` ping of the type sets the type's count back to 0 ... The counts and marks
  // are kept in the calibration, so they last across sessions."
  expect(stored(w), `own: ${JSON.stringify(own)}; stored: ${JSON.stringify(stored(w))}`).toEqual([{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'a@1270000', at: 1_270_000, zero: true }, { id: 'b@1270000', at: 1_270_000, zero: false }] }])
})

acrossReload(
  'U28c-1b: zero-read, reused (session 1), then one zero-read ping (session 2) leaves general-purpose eligible',
  { timeoutMs: 20_000 },
  async ($, on, kept) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a'), row('b')], kept })
    answer(w, 'a', emptyReply(ZERO_READ))
    await at(w, 290 * SECOND)
    return w
  },
  async ($, on, kept) => {
    // a new session (another id; the store is kept, the session's state is new)
    kept.state.clear()
    const start = kept.now!
    for (const one of kept.agents) one.status = 'completed'
    const w = await session($, on, { kept, sessionId: 'session-2' })
    // This copy must finish its first tick before it first lists c.
    await w.clock.set(start + 5 * SECOND)
    w.agents.push(row('c', { at: start }))
    const before = JSON.stringify((coreState(w) as CoreState).calibration.unshared)
    answer(w, 'c', emptyReply(ZERO_READ)) // one zero-read ping in this session
    await w.clock.set(start + 275 * SECOND)
    expect((coreState(w) as CoreState).calibration.unshared?.[0]?.seen.map(one => one.zero)).toEqual([false, true])
    // d, another general-purpose helper, makes a request and waits
    const dAt = w.clock.now()
    w.agents.push(row('d', { at: dAt }))
    await w.clock.set(dAt + 280 * SECOND)
    const log = logOf(w, 'session-2')
    const marks = log.filter((one: LogRecord) => one.event === 'calibrate' && one.reason === 'unshared')
    const stops = log.filter((one: LogRecord) => one.event === 'stop' && one.reason === 'unshared')
    const detail = `session 2 started with ${before}; marks: ${JSON.stringify(marks)}; stops: ${JSON.stringify(stops)}`
    // the zero-read pings were not in a row: d gets its ping
    expect(callsOf(w, 'd').length, detail).toBe(1)
  },
)

for (const unshared of [{}, [{ project: '/projects/demo', type: 5, seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }]]) test('malformed store at start is sanitized', async ($, on) => {
 const w = await session($, on, { agents: [row('a')], storedCalibration: { pingAfterMs: 270000, delays: [], lateness: [], unshared: unshared as never } })
 answer(w, 'a', 'held')
 await at(w, 275000)
 expect(callsOf(w, 'a')).toHaveLength(1)
 expect(await statusLine($, w, 'main')).toBe('main')
 w.store.set('calibration-from', { pingAfterMs: 270000, delays: [], lateness: [], unshared: {} })
 await at(w, 280000)
 expect(await statusLine($, w, 'main')).toBe('main')
})
test('next tick adopts another session mark then reset', async ($, on) => {
 const w = await session($, on, { agents: [row('a', { type: 'x' })] })
 const cal = { pingAfterMs: 270000, delays: [], lateness: [], unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }] }
 w.store.set('calibration-from', cal)
 await at(w, 275000)
 expect(callsOf(w, 'a')).toHaveLength(0)
 w.store.set('calibration-from', { ...cal, unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'reset', at: T0 + 275001, zero: false }] }] })
 await at(w, 280000)
 expect(callsOf(w, 'a')).toHaveLength(1)
})

acrossReload('session start merges stored observations into resumed calibration', {},
  async ($, on, kept) => {
    const w = await session($, on, { kept })
    w.store.set('calibration-from', { pingAfterMs: 270000, delays: [], lateness: [], unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }] })
    return w
  },
  async ($, on, kept) => {
    const w = await session($, on, { kept })
    expect((coreState(w) as CoreState).calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }])
  },
)

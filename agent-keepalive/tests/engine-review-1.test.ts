// the wiring's first review: one test, or a few, for each of its findings that
// the design still has a rule for, from the reviewers' reproductions.
// docs/design.md is the specification: "A ping's life", "Calibration", "State
// and reloads", and "Edge cases" → "The wiring". each test names the finding it
// pins.
import { describe, expect, test } from 'claude-code/testing'
import type { Calibration, CoreState, LogRecord } from '../types'
import {
  PLUGIN, SECOND, SESSION, T0, acrossReload, answer, at, callsOf, coreState, emptyReply, endSession, logLines, logOf, release, row, session, stateOf, thrown,
} from './engine-harness'
import type { Kept } from './engine-harness'

const pingLines = (lines: LogRecord[]) => lines.filter(one => one.event === 'ping')

// ---------------------------------------------------------------------------
// C1: an old copy of the plugin does not write over the state of the new one.

describe('C1 the wiring writes $.state only on the version it last read or wrote', () => {
  test('a write refused on its version is not retried, and leaves the state the other copy wrote', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 20 * SECOND)
    const held = stateOf(w, 'core')
    if (held === undefined) throw new Error('no state was written')
    // a new copy of the plugin, after a reload, writes its own state.
    const other = { ...(held.value as CoreState), backoffMs: 99 }
    w.state.set(`${PLUGIN}/core/`, { value: other, version: held.version + 1 })
    // the ticks change the state (each one's time).
    await at(w, 60 * SECOND)
    expect(coreState(w)).toEqual(other)
    expect(w.stateRefusals.filter(one => one.key === 'core')).toHaveLength(1)
    // the copy that lost the state ticks no more: the other copy pings.
    await at(w, 280 * SECOND)
    expect(w.calls).toEqual([])
    expect(coreState(w)).toEqual(other)
  })

  let before = 0
  acrossReload(
    'the new copy writes its state at its start, so a write on the version the old copy last saw is refused',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      answer(w, 'helper-a', 'held')
      await at(w, 275 * SECOND - 1)
      before = stateOf(w, 'core')?.version ?? 0
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      expect(stateOf(w, 'core')?.version).toBeGreaterThan(before)
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual(['helper-a@1270000'])
    },
  )
})

// ---------------------------------------------------------------------------
// C2: sessions sharing the store write over each other's calibration. the
// stored ping time never moves later.

describe('C2 the stored calibration never moves later', () => {
  test("another session's earlier ping time, stored after this session read the store, is not written over", async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 274 * SECOND)
    // a session beside this one stores what it learned.
    w.store.set('calibration-from', { pingAfterMs: 240_000, delays: [], lateness: [] })
    await release(w, 'helper-a')
    const stored = w.store.get('calibration-from') as Calibration
    expect(stored.pingAfterMs).toBeLessThanOrEqual(240_000)
    // only the ping time is merged: the samples are this session's own.
    const own = (coreState(w) as CoreState).calibration
    expect(own.pingAfterMs).toBe(270_000)
    expect(stored.delays).toEqual(own.delays)
    expect(stored.lateness).toEqual(own.lateness)
  })

  // the Claude seat's R2: session B runs while session A stores 255 s; a
  // session C started after both starts from 255 s.
  const shared = new Map<string, unknown>()
  const sharing = (): Kept => ({ state: new Map(), files: new Map(), store: shared, agents: [], now: null })
  const LEARNED: Calibration = { pingAfterMs: 255_000, delays: [3_000], lateness: [0] }

  test("session B: a ping time session A stored (255 s) is not moved later by B's writes, and B keeps its own", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], kept: sharing() })
    await at(w, 20 * SECOND)
    w.store.set('calibration-from', LEARNED)
    await at(w, 40 * SECOND)
    expect((w.store.get('calibration-from') as Calibration).pingAfterMs).toBeLessThanOrEqual(255_000)
    // a running session does not adopt another session's ping time.
    await at(w, 270 * SECOND - 1)
    expect(w.calls).toEqual([])
    await at(w, 275 * SECOND - 1)
    expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
    expect((w.store.get('calibration-from') as Calibration).pingAfterMs).toBeLessThanOrEqual(255_000)
  })

  test('session C, started after A and B: its first ping comes at the learned 255 s', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], kept: sharing() })
    await at(w, 255 * SECOND - 1)
    expect(w.calls).toEqual([])
    await at(w, 260 * SECOND)
    expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
  })

  // the save at the start of a resumed state writes the calibration too.
  acrossReload(
    'the save at the start of a resumed state does not move the stored ping time later',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 20 * SECOND)
      // another session stores an earlier ping time during the reload.
      kept.store.set('calibration-from', { pingAfterMs: 240_000, delays: [], lateness: [] })
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      expect((coreState(w) as CoreState).calibration.lateness.length).toBeGreaterThan(0)
      expect((w.store.get('calibration-from') as Calibration).pingAfterMs).toBeLessThanOrEqual(240_000)
      expect(w.storeSets.every(one => (one.value as Calibration).pingAfterMs <= 240_000)).toBe(true)
      // the resumed session keeps its own ping time.
      await at(w, 270 * SECOND - 1)
      expect(w.calls).toEqual([])
      await at(w, 275 * SECOND - 1)
      expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
    },
  )
})

// ---------------------------------------------------------------------------
// C3: many deadlines at once (the Claude seat's P1).

describe('C3 many deadlines at once', () => {
  test('three pings past their deadline on one tick: each is logged once, and frees its slot', async ($, on) => {
    const helpers = ['helper-a', 'helper-b', 'helper-c']
    const w = await session($, on, { agents: helpers.map(id => row(id)) })
    for (const id of helpers) answer(w, id, 'held')
    await at(w, 275 * SECOND - 1)
    expect(w.calls.map(one => one.helperId)).toEqual(helpers)
    await at(w, 325 * SECOND)
    expect(pingLines(logLines(w))).toEqual([])
    await at(w, 335 * SECOND)
    expect(pingLines(logLines(w)).map(one => [one.ping, one.reason])).toEqual([
      ['helper-a@1270000', 'deadline'],
      ['helper-b@1270000', 'deadline'],
      ['helper-c@1270000', 'deadline'],
    ])
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    await at(w, 360 * SECOND)
    expect(pingLines(logLines(w))).toHaveLength(3)
    expect(w.tools).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// C8: the session id changes within one process (/clear), with no
// session.start (the Claude seat's R1).

describe('C8 a /clear', () => {
  test("after /clear, a ping line goes to the new session id's log and names it; the state takes the new id", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 100 * SECOND)
    await endSession($, w, 'clear', 'session-2')
    await at(w, 275 * SECOND - 1)
    expect(pingLines(logOf(w, 'session-2')).map(one => [one.session, one.ping, one.outcome])).toEqual([['session-2', 'helper-a@1270000', 'reused']])
    expect(pingLines(logOf(w, SESSION))).toEqual([])
    expect((coreState(w) as CoreState).session).toBe('session-2')
  })

  for (const [name, settled, line] of [
    ['result', emptyReply(), ['ping', 'helper-a@1270000', 'reused']],
    ['refusal', thrown(), ['skip', undefined, 'refused']],
  ] as const) {
    test(`a ${name} that comes between the /clear and the next tick goes to the new session id's log and names it`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a')] })
      answer(w, 'helper-a', 'held')
      await at(w, 271 * SECOND)
      await endSession($, w, 'clear', 'session-2')
      await release(w, 'helper-a', settled)
      expect(logOf(w, 'session-2').map(one => [one.session, one.event, one.ping, one.outcome ?? one.reason])).toEqual([['session-2', ...line]])
      expect(logOf(w, SESSION).filter(one => one.event !== 'calibrate')).toEqual([])
    })
  }

  test('after /clear with the session state reset by the host, the state is saved again, on its new version, with the pings in flight', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 275 * SECOND - 1)
    await endSession($, w, 'clear', 'session-2')
    w.state.clear()
    await w.clock.advance(SECOND)
    await release(w, 'helper-a')
    await at(w, 285 * SECOND)
    const state = coreState(w) as CoreState
    expect(state.session).toBe('session-2')
    expect(state.helpers['helper-a']?.warm).toBe(true)
    expect(pingLines(logOf(w, 'session-2')).map(one => [one.ping, one.outcome])).toEqual([['helper-a@1270000', 'reused']])
  })

  test('a /clear whose host resets the state before the new id shows: the state is saved again, and takes the new id once it shows', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 100 * SECOND)
    await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } } as Parameters<typeof $.session.end>[0])
    w.state.clear()
    await at(w, 110 * SECOND)
    expect((coreState(w) as CoreState | undefined)?.session).toBe(SESSION)
    w.sessionId = 'session-2'
    await at(w, 275 * SECOND - 1)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    const state = coreState(w) as CoreState
    expect(state.session).toBe('session-2')
    expect(Object.keys(state.pings)).toEqual(['helper-a@1270000'])
  })

  test('a session id that cannot be read at a tick does not stop the ticks', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    w.isSessionIdBroken = true
    await at(w, 275 * SECOND - 1)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  acrossReload(
    'a reload after /clear resumes the state under the new id: the ping in flight is closed, and one new ping launches',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      answer(w, 'helper-a', 'held')
      await at(w, 100 * SECOND)
      await endSession($, w, 'clear', 'session-2')
      await at(w, 275 * SECOND - 1)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept, sessionId: 'session-2' })
      await at(w, 290 * SECOND)
      expect(w.calls.map(one => [one.helperId, one.at])).toEqual([['helper-a', 1_279_999]])
      expect(pingLines(logOf(w, 'session-2')).map(one => [one.session, one.ping, one.outcome, one.reason])).toEqual([
        ['session-2', 'helper-a@1270000', 'failed', 'reload'],
        ['session-2', 'helper-a@1279999', 'reused', undefined],
      ])
    },
  )
})

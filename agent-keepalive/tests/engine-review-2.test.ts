// the wiring's second review: one test, or a few, for each of its findings that
// the design still has a rule for, from the reviewers' reproductions (R2P5,
// R2P6). docs/design.md is the specification: "State and reloads", and "Edge
// cases" → "The wiring", above all "After a refused write…". each test names the
// finding it pins.
//
// a reload in the test kit: the kit loads the module afresh for each test, so a
// reload is two tests (acrossReload), and two copies of the plugin never run in
// one test. in a test of the old copy, the new copy's start is played by what
// the old copy sees of it: the new copy reads the session's state and writes it
// again at once on the version read (claimByNewCopy). what the session's state
// holds when the old copy's test ends is what the new copy's test starts on.
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import {
  LONG, SECOND, SESSION, acrossReload, answer, at, claimByNewCopy, coreState, endSession, logLines, release, row, session, stateOf,
} from './engine-harness'

const pingLines = (lines: LogRecord[]) => lines.filter(one => one.event === 'ping')

// ---------------------------------------------------------------------------
// C1 and C-r2-1: an old copy still settling after a reload writes no log line
// and makes no ping.

describe('C1 and C-r2-1 an old copy still settling after a reload', () => {
  // R2P5: the reload comes while the old copy's tick at T0 + 270 s runs, after
  // it read the list and before it wrote its state. "A helper has at most one
  // ping in flight": the old copy's refused tick launches nothing.
  let oldCopyCalls = 0
  acrossReload(
    "R2P5 a tick that a reload overtakes launches nothing beside the new copy's ping",
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 270 * SECOND - 1)
      let claim: { value: unknown; version: number } | null = null
      w.onList = () => {
        if (claim === null) claim = claimByNewCopy(w)
      }
      await at(w, 271 * SECOND)
      w.onList = undefined
      if (claim === null) throw new Error('no tick read the list')
      oldCopyCalls = w.calls.length
      expect(stateOf(w, 'core')).toEqual(claim)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      answer(w, 'helper-a', 'held')
      await at(w, 285 * SECOND)
      expect({ oldCopyCalls, newCopyCalls: w.calls.length }).toEqual({ oldCopyCalls: 0, newCopyCalls: 1 })
    },
  )

  // the same at a ping's deadline (T0 + 330 s): the old copy's refused tick
  // logs nothing; the new copy closes the ping at its first tick, once.
  acrossReload(
    'a deadline tick that a reload overtakes logs nothing; the new copy closes the ping',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      answer(w, 'helper-a', 'held')
      await at(w, 330 * SECOND - 1)
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual(['helper-a@1270000'])
      let claim: { value: unknown; version: number } | null = null
      w.onList = () => {
        if (claim === null) claim = claimByNewCopy(w)
      }
      await at(w, 331 * SECOND)
      w.onList = undefined
      if (claim === null) throw new Error('no tick read the list')
      expect(pingLines(logLines(w))).toEqual([])
      expect(stateOf(w, 'core')).toEqual(claim)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.at, one.ping, one.outcome, one.reason])).toEqual([[1_336_000, 'helper-a@1270000', 'failed', 'reload']])
      expect((coreState(w) as CoreState).backoffMs).toBe(0)
    },
  )

  test("a copy that learns that it is replaced just before a ping's call makes no call", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b', { at: 1_005_000 })] })
    answer(w, 'helper-a', 'held')
    await at(w, 275 * SECOND - 1)
    // helper-b's launch waits for its read of the clock, the first one after
    // the tick's write of the state.
    let open!: () => void
    const wait = new Promise<void>(resolve => (open = resolve))
    w.onStateSet = () => {
      w.onStateSet = undefined
      w.onClockNow = () => {
        w.onClockNow = undefined
        return wait
      }
    }
    await at(w, 275 * SECOND)
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual(['helper-a@1270000', 'helper-b@1275000'])
    claimByNewCopy(w)
    // the write of helper-a's result is refused.
    await release(w, 'helper-a')
    expect(w.stateRefusals).toHaveLength(1)
    open()
    await w.clock.settle()
    expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
  })
})

// ---------------------------------------------------------------------------
// C-r2-2: a refused write is the host's reset only when no core state stands.

describe('C-r2-2 a refused write after a session change', () => {
  // R2P6: a /clear whose new id has not shown yet, then a reload while a ping
  // runs.
  test('R2P6 after a /clear, the old copy does not retry a refused write over the state a new copy claimed', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 275 * SECOND)
    await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } } as Parameters<typeof $.session.end>[0])
    const claimed = claimByNewCopy(w)
    await w.clock.advance(2 * SECOND)
    await release(w, 'helper-a')
    expect(w.stateRefusals).toHaveLength(1)
    expect(stateOf(w, 'core')).toEqual(claimed)
    await at(w, 300 * SECOND)
    expect(stateOf(w, 'core')).toEqual(claimed)
    expect(pingLines(logLines(w))).toEqual([])
  })

  // the new id shows before the new copy starts: the new copy does not resume
  // the old session's state and writes a fresh one; the old copy then sees the
  // new id at its tick.
  test('after a /clear, an old copy that takes the new id does not write over the fresh state a new copy wrote', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 100 * SECOND)
    await endSession($, w, 'clear', 'session-2')
    const claimed = claimByNewCopy(w, value => ({ ...value, session: 'session-2', helpers: {}, pings: {} }))
    await at(w, 120 * SECOND)
    expect(stateOf(w, 'core')).toEqual(claimed)
    await at(w, 280 * SECOND)
    expect(stateOf(w, 'core')).toEqual(claimed)
    expect(w.calls).toEqual([])
  })
})

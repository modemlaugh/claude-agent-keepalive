// state and reloads: docs/design.md, "State and reloads" and "Edge cases" ("A
// reload", "The wiring"). the core's whole state is kept in $.state
// (agent-keepalive.core) after each change, so a reload of the plugin resumes
// it, and closes the pings that were in flight: their results go to the copy
// that made the calls.
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import {
  PLUGIN, REUSED, SESSION, T0, ZERO_READ, acrossReload, answer, at, callsOf, claimByNewCopy, coreState, emptyReply, endSession, logLines, logOf, release, row, session, startAgain, stateOf,
} from './engine-harness'
import type { Kept, World } from './engine-harness'

const state = (w: World) => coreState(w) as CoreState
const lines = (w: World) => logLines(w).filter(one => one.event !== 'calibrate')
const short = (one: LogRecord) => [one.event, one.ping ?? one.helper, one.at, one.outcome ?? null, one.reason ?? null]

describe('state and reloads', () => {
  test("after a change, $.state holds the core's state under agent-keepalive.core", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 274_999)
    expect(w.stateSets.length).toBeGreaterThan(0)
    expect(w.stateSets.every(one => one.plugin === 'agent-keepalive' && one.key === 'core')).toBe(true)
    expect(state(w)).toMatchObject({ v: 2, session: SESSION, helpers: { 'helper-a': { id: 'helper-a', gen: T0 } } })
    expect(Object.values(state(w).pings)).toEqual([expect.objectContaining({ id: 'helper-a@1270000', helperId: 'helper-a' })])
  })

  test('a state with v 1 is not resumed, and the key held is left alone', async ($, on) => {
    const old = {
      v: 1,
      session: SESSION,
      helpers: { 'helper-a': { id: 'helper-a', gen: T0, base: T0, spent: 0, pings: 1, launchFailures: 0, warm: false, logged: [] } },
      pings: { 'launch-0': { key: 'launch-0', pingId: 'ping-9', helperId: 'helper-a', gen: T0, base: T0, launchAt: T0, latenessMs: 0, measured: false, logged: false } },
      calibration: { pingAfterMs: 200_000, delays: [], lateness: [] },
      backoffUntil: 0,
      backoffMs: 0,
      lastTickAt: T0,
      nextKey: 1,
    }
    const held = { value: { session: SESSION, agents: { 'ping-9': [{ kind: 'step', index: 0, at: T0 }] } }, version: 1 }
    const kept: Kept = {
      state: new Map<string, { value: unknown; version: number }>([[`${PLUGIN}/core/`, { value: old, version: 1 }], [`${PLUGIN}/held/`, held]]),
      files: new Map(), store: new Map(), agents: [], now: null,
    }
    const w = await session($, on, { kept, agents: [row('helper-a')] })
    expect(stateOf(w, 'core')?.version).toBeGreaterThan(1)
    expect(state(w)).toMatchObject({ v: 2, helpers: {}, pings: {}, calibration: { pingAfterMs: 270_000 } })
    expect([Object.keys(state(w).helpers), Object.keys(state(w).pings)]).toEqual([[], []])
    await at(w, 274_999)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000])
    expect(logLines(w).filter(one => one.reason === 'reload' || one.reason === 'deadline')).toEqual([])
    expect(stateOf(w, 'held')).toEqual(held)
    expect([...w.stateGets, ...w.stateSets].filter(one => one.key !== 'core')).toEqual([])
  })
})

describe('a reload while a ping runs', () => {
  const upTo = (reloadAt: number) => async ($: Parameters<typeof session>[0], on: Parameters<typeof session>[1], kept: Kept) => {
    const w = await session($, on, { agents: [row('helper-a')], kept })
    answer(w, 'helper-a', 'held')
    await at(w, reloadAt)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000])
    return w
  }

  acrossReload(
    'a reload while a ping runs, the helper still in time: the ping is closed, and the helper pinged again on the first tick',
    {},
    upTo(272_000),
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 277_000)
      expect(lines(w).map(short)).toEqual([
        ['ping', 'helper-a@1270000', 1_277_000, 'failed', 'reload'],
        ['ping', 'helper-a@1277000', 1_277_000, 'reused', null],
      ])
      const closed = lines(w)[0]!
      expect([closed.launchAt, closed.spent, 'requestAt' in closed, 'delayMs' in closed]).toEqual([1_270_000, 0, false, false])
      expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_277_000])
      expect(state(w).backoffMs).toBe(0)
    },
  )

  acrossReload(
    'a reload while a ping runs, the helper too late: the ping is closed, and the generation goes cold',
    {},
    upTo(283_000),
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 300_000)
      expect(lines(w).map(short)).toEqual([
        ['ping', 'helper-a@1270000', 1_288_000, 'failed', 'reload'],
        ['stop', 'helper-a', 1_288_000, null, 'cold'],
      ])
      expect(w.calls).toEqual([])
    },
  )

  test("the old copy's late result changes nothing and logs nothing", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 271_000)
    const claimed = claimByNewCopy(w)
    await at(w, 272_000)
    const stores = w.storeSets.length
    await release(w, 'helper-a', emptyReply(ZERO_READ))
    await at(w, 300_000)
    expect(stateOf(w, 'core')).toEqual(claimed)
    expect(w.stateRefusals).toEqual([{ plugin: PLUGIN, key: 'core' }])
    expect(lines(w)).toEqual([])
    expect(w.storeSets).toHaveLength(stores)
    expect(w.calls).toHaveLength(1)
  })
})

describe('a session start that comes again in the same copy', () => {
  test('a session start that comes again in the same copy keeps the ping in flight, and its result counts', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272_000)
    await startAgain($)
    await at(w, 273_000)
    await release(w, 'helper-a', emptyReply(REUSED))
    await at(w, 277_000)
    expect(w.calls).toHaveLength(1)
    expect(lines(w).map(short)).toEqual([['ping', 'helper-a@1270000', 1_273_000, 'reused', null]])
    expect(state(w).helpers['helper-a']?.base).toBe(1_270_000)
  })

  test("a session start that comes again under another id ignores the result of the old session's ping", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272_000)
    w.sessionId = 'session-2'
    await startAgain($)
    await at(w, 273_000)
    await release(w, 'helper-a', emptyReply(REUSED))
    await at(w, 276_000)
    expect([...logOf(w, 'session-1'), ...logOf(w, 'session-2')].filter(one => one.event === 'ping')).toEqual([])
    expect(state(w).session).toBe('session-2')
    expect([state(w).helpers, state(w).pings, state(w).calibration.delays]).toEqual([{}, {}, []])
  })

  test('a ping in flight at a session start that comes again is not closed by the next tick', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272_000)
    await startAgain($)
    await at(w, 278_000)
    expect(Object.keys(state(w).pings)).toEqual(['helper-a@1270000'])
    await release(w, 'helper-a', emptyReply(REUSED))
    expect(lines(w).map(short)).toEqual([['ping', 'helper-a@1270000', 1_278_000, 'reused', null]])
    expect(w.calls).toHaveLength(1)
  })

  test("a session start that comes again waits for the copy's own write of the state", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 269_999)
    // the write of the tick at T0 + 270 s takes 2 s, any later one no time.
    w.stateSetMs = 2_000
    await at(w, 271_000)
    w.stateSetMs = undefined
    const started = startAgain($)
    await at(w, 272_000)
    await started
    expect(w.calls.map(one => one.at)).toEqual([1_272_000])
    expect(lines(w).map(short)).toEqual([['ping', 'helper-a@1270000', 1_272_000, 'reused', null]])
    expect(w.stateRefusals).toEqual([])
  })

  // a promise, and what settles it: an engine call that the test holds.
  const gate = () => {
    let open!: () => void
    const wait = new Promise<void>(resolve => (open = resolve))
    return { wait, open }
  }

  test("a ping's result that comes while the session starts again counts", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272_000)
    // the start has read the state, and its write takes 2 s.
    w.stateSetMs = 2_000
    const started = startAgain($)
    await at(w, 273_000)
    await release(w, 'helper-a', emptyReply(REUSED))
    await at(w, 274_000)
    w.stateSetMs = undefined
    await at(w, 278_000)
    await started
    expect(lines(w).map(short)).toEqual([['ping', 'helper-a@1270000', 1_273_000, 'reused', null]])
    expect(state(w).helpers['helper-a']).toMatchObject({ base: 1_270_000, warm: true })
    expect(w.stateRefusals).toEqual([])
  })

  test('a tick under way when the session starts again changes nothing: the next one pings', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 269_999)
    const root = gate()
    w.onRoot = () => root.wait
    await at(w, 271_000)
    w.onRoot = undefined
    w.stateSetMs = 2_000
    const started = startAgain($)
    await at(w, 272_000)
    root.open()
    await at(w, 273_000)
    w.stateSetMs = undefined
    await at(w, 278_000)
    await started
    expect(w.calls.map(one => one.at)).toEqual([1_278_000])
    expect(w.stateRefusals).toEqual([])
  })

  // nothing of the old session is in the state, and no line of its ping.
  const expectAfresh = (w: World) => {
    expect(state(w).session).toBe('session-2')
    expect([state(w).helpers, state(w).pings, state(w).calibration.delays]).toEqual([{}, {}, []])
    expect([...logOf(w, 'session-1'), ...logOf(w, 'session-2')].filter(one => one.event === 'ping')).toEqual([])
  }

  test("a session start that comes again under another id takes over nothing of the old session: a tick's read of the id ends meanwhile", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 274_999)
    const id = gate()
    w.onSessionId = () => id.wait
    await at(w, 275_000)
    w.onSessionId = undefined
    w.sessionId = 'session-2'
    const read = gate()
    w.onStateGet = () => read.wait
    const started = startAgain($)
    await w.clock.settle()
    id.open()
    await w.clock.settle()
    w.onStateGet = undefined
    read.open()
    await started
    expectAfresh(w)
  })

  test("a session start that comes again under another id takes over nothing of the old session: a ping's result comes meanwhile", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 274_999)
    await endSession($, w, 'clear', 'session-2')
    // the start's own read of the id waits; a read after it does not.
    const id = gate()
    w.onSessionId = () => {
      w.onSessionId = undefined
      return id.wait
    }
    const started = startAgain($)
    await w.clock.settle()
    await release(w, 'helper-a', emptyReply(REUSED))
    id.open()
    await started
    await w.clock.settle()
    expectAfresh(w)
  })
})

// the host clears the session's state while a ping runs, and the id changes
// with no end of the session: the write of the result is the first to see it.
describe('a state that the host cleared under a write', () => {
  const resultAfter = async ($: Parameters<typeof session>[0], on: Parameters<typeof session>[1], id: unknown) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 271_000)
    w.sessionId = id as string
    w.state.set(`${PLUGIN}/core/`, { value: undefined, version: 50 })
    await release(w, 'helper-a', emptyReply(REUSED))
    return w
  }
  const pings = (w: World, id: string) => logOf(w, id).filter(one => one.event === 'ping').length

  test('is saved again under the id that holds then, and the line goes to its log', async ($, on) => {
    const w = await resultAfter($, on, 'session-2')
    expect([state(w).session, pings(w, 'session-2'), pings(w, SESSION)]).toEqual(['session-2', 1, 0])
  })

  for (const [name, id] of [['empty text', ''], ['a number', 7]] as const) {
    test(`keeps its id when the engine answers ${name} for the id`, async ($, on) => {
      const w = await resultAfter($, on, id)
      expect([state(w).session, pings(w, SESSION)]).toEqual([SESSION, 1])
    })
  }
})

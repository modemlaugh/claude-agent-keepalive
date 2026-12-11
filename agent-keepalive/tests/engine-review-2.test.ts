// the wiring's second review: one test, or a few, for each of its open
// findings, from the reviewers' reproductions (R2P1 to R2P8). docs/design.md is
// the specification: "Edge cases" → "The wiring", above all "After a refused
// write…" and "The copy that holds the state reads the held events at each
// tick…". each test names the finding it pins.
//
// a reload in the test kit: the kit loads the module afresh for each test, so a
// reload is two tests (acrossReload), and two copies of the plugin never run in
// one test. in a test of the old copy, the new copy's start is played by what
// the old copy sees of it: the new copy reads the session's state and writes it
// again at once on the version read (claimByNewCopy). in a test of the copy
// that holds the state, an old copy still settling is played by its writes of
// the held events (handOverAs). what the session's state holds when the old
// copy's test ends is what the new copy's test starts on.
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import {
  LONG, PLUGIN, REUSED, SECOND, SESSION, T0, acrossReload, at, coreState, endSession, logLines, report, row, session, stateOf, step,
} from './engine-harness'
import type { World } from './engine-harness'

const CORE_AT = `${PLUGIN}/core/`
const HELD_AT = `${PLUGIN}/held/`
const LAUNCH = T0 + 270 * SECOND

const pingLines = (lines: LogRecord[]) => lines.filter(one => one.event === 'ping')
const stepsOf = (w: World, agentId: string) => w.steps.filter(one => one.agentId === agentId)
const stopsOf = (w: World) => w.tools.filter(one => one.tool === 'TaskStop').map(one => String(one.input.task_id))
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

// the plugin's held events in $.state, as types/index.d.ts declares them.
type HeldValue = { session: string; agents: Record<string, unknown[]>; launches?: unknown[]; passed?: string[] }
const heldValue = (w: World): HeldValue | undefined => stateOf(w, 'held')?.value as HeldValue | undefined

// the listed row of an agent.
function listed(w: World, id: string) {
  const found = w.agents.find(one => one.id === id)
  if (found === undefined) throw new Error(`${id} is not listed`)
  return found
}

// the key of the core's one ping in flight.
function launchKey(w: World): string {
  const key = Object.values((coreState(w) as CoreState).pings)[0]?.key
  if (key === undefined) throw new Error('no ping in flight')
  return key
}

// the new copy's start, as the old copy sees it: the core's state written again
// at once, on the version read (changed by `change`, for a new copy that does
// not resume it). returns what stands from then on.
function claimByNewCopy(w: World, change: (value: CoreState) => CoreState = value => value): { value: unknown; version: number } {
  const standing = w.state.get(CORE_AT)
  if (standing === undefined) throw new Error('no state was written')
  const claimed = { value: change(copy(standing.value as CoreState)), version: standing.version + 1 }
  w.state.set(CORE_AT, claimed)
  return copy(claimed)
}

// an old copy still settling hands events over: it adds them to the held events
// in $.state, on the version that stands.
function handOverAs(w: World, add: { agents?: Record<string, unknown[]>; launches?: unknown[]; passed?: string[] }) {
  const standing = w.state.get(HELD_AT)
  const value: HeldValue = copy((standing?.value as HeldValue | undefined) ?? { session: SESSION, agents: {} })
  for (const [id, events] of Object.entries(add.agents ?? {})) value.agents[id] = [...(value.agents[id] ?? []), ...events]
  if (add.launches !== undefined) value.launches = [...(value.launches ?? []), ...add.launches]
  if (add.passed !== undefined) value.passed = [...(value.passed ?? []), ...add.passed]
  w.state.set(HELD_AT, { value, version: (standing?.version ?? 0) + 1 })
}

const stepAt = (s: number) => ({ kind: 'step', index: 0, at: T0 + s * SECOND })
const resultAt = (s: number) => ({ kind: 'result', at: T0 + s * SECOND, usage: REUSED, serverToolUses: 0 })

// ---------------------------------------------------------------------------
// C1 and C-r2-1: what an old copy learns after a reload reaches the new copy,
// and the old copy writes no log line, launches nothing and stops nothing.

describe('C1 and C-r2-1 an old copy still settling after a reload', () => {
  // R2P1, C1's listed place: the spawn answers only after the reload, and the
  // fork's row gives no start until then. the first step is held and in $.state
  // before its request goes; the reload comes while the request is in flight;
  // the result comes back to the hook that raised the step, in the old copy.
  acrossReload(
    'R2P1 a reload between a held first step and its result: the ping is logged reused, with its step time',
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept, spawnAnswerMs: 30 * SECOND, pingStart: 'none', stepMs: 3 * SECOND })
      await at(w, 276 * SECOND)
      const pending = step($, 'ping-1', 0)
      await w.clock.advance(SECOND)
      const claimed = claimByNewCopy(w)
      await w.clock.advance(2 * SECOND)
      await pending
      expect(stepsOf(w, 'ping-1')).toHaveLength(1)
      // the old copy wrote no core state over the new copy's, and no log line.
      expect(w.state.get(CORE_AT)).toEqual(claimed)
      expect(pingLines(logLines(w))).toEqual([])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept, spawnAnswerMs: 30 * SECOND })
      await w.clock.advance(SECOND)
      await report($, w, 'ping-1')
      // the engine lists the fork's start: a tick maps it.
      listed(w, 'ping-1').startTime = LAUNCH
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.ping ?? null, one.outcome, one.reason ?? null, one.requestAt ?? null])).toEqual([
        ['ping-1', 'reused', null, T0 + 276 * SECOND],
      ])
    },
  )

  // R2P2: the same with a ping the core knows (its spawn answered at once): the
  // reload comes while its first request is in flight.
  acrossReload(
    "R2P2 a reload while a mapped ping's first request is in flight: one reused line, and the helper warm",
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept, stepMs: 3 * SECOND })
      await at(w, 274 * SECOND)
      const pending = step($, 'ping-1', 0)
      await w.clock.advance(1.5 * SECOND)
      const claim = claimByNewCopy(w)
      await w.clock.advance(1.5 * SECOND)
      await pending
      expect(w.state.get(CORE_AT)).toEqual(claim)
      expect(pingLines(logLines(w))).toEqual([])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await w.clock.advance(SECOND)
      await report($, w, 'ping-1')
      await at(w, 300 * SECOND)
      const lines = logLines(w)
      expect({
        pings: pingLines(lines).map(one => [one.ping ?? null, one.outcome, one.reason ?? null]),
        stopsAndSkips: lines.filter(one => one.event === 'stop' || one.event === 'skip').map(one => [one.helper, one.event, one.reason]),
        warm: (coreState(w) as CoreState).helpers['helper-a']?.warm ?? null,
      }).toEqual({ pings: [['ping-1', 'reused', null]], stopsAndSkips: [], warm: true })
    },
  )

  // R2P4: the spawn answers the old copy after the reload; the step and its
  // result came before it and are in $.state. "A ping line is written once per
  // ping".
  acrossReload(
    'R2P4 a ping whose spawn answers the old copy after a reload is logged once',
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept, spawnAnswerMs: 8 * SECOND, pingStart: 'none' })
      await at(w, 276 * SECOND)
      await step($, 'ping-1', 0)
      const claim = claimByNewCopy(w)
      // the spawn answers the old copy at T0 + 278 s.
      await at(w, 279 * SECOND)
      expect(w.state.get(CORE_AT)).toEqual(claim)
      expect(pingLines(logLines(w))).toEqual([])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await report($, w, 'ping-1')
      listed(w, 'ping-1').startTime = LAUNCH
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.ping ?? null, one.outcome, one.reason ?? null])).toEqual([['ping-1', 'reused', null]])
      expect(stopsOf(w)).toEqual([])
    },
  )

  // the old copy learns it is replaced at the report, then the spawn answers
  // it: both reach the new copy, which maps the ping by the spawn's answer.
  acrossReload(
    'a report and then the spawn answering an old copy that already knows it is replaced: both reach the new copy',
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept, spawnAnswerMs: 12 * SECOND, pingStart: 'none' })
      await at(w, 276 * SECOND)
      await step($, 'ping-1', 0)
      const claim = claimByNewCopy(w)
      await w.clock.advance(SECOND)
      const ended = await report($, w, 'ping-1')
      expect(typeof ended.consumed).toBe('string')
      // the spawn answers the old copy at T0 + 282 s.
      await at(w, 283 * SECOND)
      expect(w.state.get(CORE_AT)).toEqual(claim)
      expect(pingLines(logLines(w))).toEqual([])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.ping ?? null, one.outcome, one.reason ?? null])).toEqual([['ping-1', 'reused', null]])
      expect(stopsOf(w)).toEqual([])
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    },
  )

  // a report reaching the old copy (the review's place e): the new copy ends
  // the ping at the report, and does not stop it at its deadline.
  acrossReload(
    'a report that reaches the old copy after a reload ends the ping in the new copy: one ended-early line, no stop',
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 272 * SECOND)
      const claim = claimByNewCopy(w)
      await report($, w, 'ping-1')
      expect(w.state.get(CORE_AT)).toEqual(claim)
      expect(pingLines(logLines(w))).toEqual([])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.ping ?? null, one.outcome, one.reason ?? null, one.at])).toEqual([
        ['ping-1', 'failed', 'ended-early', T0 + 272 * SECOND],
      ])
      expect(stopsOf(w)).toEqual([])
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    },
  )

  // R2P5: the reload comes while the old copy's tick at T0 + 270 s runs, after
  // it read the list and before it wrote its state. "A helper has at most one
  // ping in flight": the old copy's refused tick launches nothing.
  let oldCopySpawns = 0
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
      oldCopySpawns = w.spawns.filter(one => one.parentAgentId === 'helper-a').length
      expect(w.state.get(CORE_AT)).toEqual(claim)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 285 * SECOND)
      const newCopySpawns = w.spawns.filter(one => one.parentAgentId === 'helper-a').length
      expect({ oldCopySpawns, newCopySpawns }).toEqual({ oldCopySpawns: 0, newCopySpawns: 1 })
    },
  )

  // the same at a ping's deadline (T0 + 330 s): the old copy's refused tick
  // stops nothing and logs nothing; the new copy stops the ping, once.
  let oldCopyStops: string[] = []
  acrossReload(
    'a deadline tick that a reload overtakes stops nothing and logs nothing; the new copy stops the ping',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 330 * SECOND - 1)
      expect(Object.values((coreState(w) as CoreState).pings).map(one => one.pingId)).toEqual(['ping-1'])
      let claim: { value: unknown; version: number } | null = null
      w.onList = () => {
        if (claim === null) claim = claimByNewCopy(w)
      }
      await at(w, 331 * SECOND)
      w.onList = undefined
      if (claim === null) throw new Error('no tick read the list')
      oldCopyStops = stopsOf(w)
      expect(pingLines(logLines(w))).toEqual([])
      expect(w.state.get(CORE_AT)).toEqual(claim)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 340 * SECOND)
      expect({ oldCopyStops, newCopyStops: stopsOf(w) }).toEqual({ oldCopyStops: [], newCopyStops: ['ping-1'] })
      expect(pingLines(logLines(w)).map(one => [one.ping ?? null, one.outcome, one.reason ?? null])).toEqual([['ping-1', 'failed', 'deadline']])
    },
  )
})

// ---------------------------------------------------------------------------
// C1 and C-r2-1, the copy that holds the state: it reads the held events at
// each tick, and delivers them in order.

describe('C1 and C-r2-1 the copy that holds the state takes what an old copy hands over', () => {
  test('the events of a ping its core knows reach the core at the next tick', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 271 * SECOND)
    expect(Object.values((coreState(w) as CoreState).pings).map(one => one.pingId)).toEqual(['ping-1'])
    // an old copy's first step of ping-1 and its result.
    handOverAs(w, { agents: { 'ping-1': [stepAt(272), resultAt(274)] }, passed: ['ping-1'] })
    await at(w, 274 * SECOND)
    expect(pingLines(logLines(w))).toEqual([])
    // the tick at T0 + 275 s.
    await at(w, 276 * SECOND)
    expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome, one.requestAt, one.delayMs])).toEqual([
      ['ping-1', 'reused', T0 + 272 * SECOND, 2 * SECOND],
    ])
    expect(heldValue(w)?.agents).toEqual({})
    // one request for the ping: its index 0 passed in the old copy.
    await step($, 'ping-1', 0)
    expect(stepsOf(w, 'ping-1')).toEqual([])
  })

  // a ping reports right after its first step: the old copy hands the step's
  // result over, and the report reaches the new copy before its next tick.
  test("a report that reaches the core's copy right after an old copy handed the ping's result over: the result comes first", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 271 * SECOND)
    handOverAs(w, { agents: { 'ping-1': [stepAt(271), resultAt(272)] }, passed: ['ping-1'] })
    await at(w, 272 * SECOND)
    const ended = await report($, w, 'ping-1')
    expect(typeof ended.consumed).toBe('string')
    expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome, one.reason ?? null])).toEqual([['ping-1', 'reused', null]])
    await at(w, 340 * SECOND)
    expect(pingLines(logLines(w))).toHaveLength(1)
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
  })

  // events handed over before a ping's deadline reach the core before the
  // tick checks the deadline.
  test("events handed over just before a ping's deadline reach the core before the tick's deadline check", async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 329 * SECOND)
    handOverAs(w, { agents: { 'ping-1': [stepAt(300), resultAt(303)] }, passed: ['ping-1'] })
    // the tick at T0 + 330 s: the ping's deadline.
    await at(w, 331 * SECOND)
    expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome, one.reason ?? null, one.requestAt])).toEqual([
      ['ping-1', 'reused', null, T0 + 300 * SECOND],
    ])
  })

  // the launch was the old copy's; its spawn never answered the new copy, and
  // the fork's row gives no start, so no tick can map it from the list.
  acrossReload(
    "a held spawn's answer maps its launch at the next tick, and the ping's held events reach the core at once",
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept, spawnAnswerMs: 40 * SECOND, pingStart: 'none' })
      await at(w, 271 * SECOND)
      expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const key = launchKey(w)
      await at(w, 274 * SECOND)
      handOverAs(w, {
        agents: { 'ping-1': [stepAt(272), resultAt(274)] },
        launches: [{ key, at: T0 + 274 * SECOND, agentId: 'ping-1' }],
        passed: ['ping-1'],
      })
      // the new copy's first tick, at T0 + 276 s.
      await at(w, 277 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome, one.requestAt])).toEqual([['ping-1', 'reused', T0 + 272 * SECOND]])
      expect(Object.values((coreState(w) as CoreState).pings).map(one => one.pingId)).toEqual(['ping-1'])
      await report($, w, 'ping-1')
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w))).toHaveLength(1)
      expect(stopsOf(w)).toEqual([])
    },
  )

  // the old copy hands over the first step and its result while the new copy
  // holds the report of the same ping: they reach the core by their time, the
  // report last.
  acrossReload(
    "events handed over take their place by time among the new copy's own held events",
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept, spawnAnswerMs: 40 * SECOND, pingStart: 'none' })
      await at(w, 271 * SECOND)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const key = launchKey(w)
      // the old copy's write of the step, which raced the new copy's start, was
      // refused: it hands the step over.
      await at(w, 272 * SECOND)
      handOverAs(w, { agents: { 'ping-1': [stepAt(270.9)] }, passed: ['ping-1'] })
      // the new copy's first tick, at T0 + 276 s, lists the fork.
      await at(w, 277 * SECOND)
      // the ping's report reaches the new copy; the old copy's hand-over of the
      // step's result, which came before it, lands as the new copy writes the
      // held report.
      await w.clock.advance(SECOND / 2)
      let isHanded = false
      w.onStateSet = e => {
        if (isHanded || e.key !== 'held') return
        isHanded = true
        handOverAs(w, { agents: { 'ping-1': [resultAt(277)] } })
      }
      const ended = await report($, w, 'ping-1')
      w.onStateSet = undefined
      expect(isHanded).toBe(true)
      expect(typeof ended.consumed).toBe('string')
      expect(pingLines(logLines(w))).toEqual([])
      // the spawn answers the old copy.
      await at(w, 278 * SECOND)
      handOverAs(w, { launches: [{ key, at: T0 + 278 * SECOND, agentId: 'ping-1' }] })
      await at(w, 340 * SECOND)
      expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome, one.reason ?? null, one.requestAt])).toEqual([
        ['ping-1', 'reused', null, T0 + 270.9 * SECOND],
      ])
      expect(stopsOf(w)).toEqual([])
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    },
  )
})

// ---------------------------------------------------------------------------
// C-r2-2: a refused write is the host's reset only when no core state stands.

describe('C-r2-2 a refused write after a session change', () => {
  // R2P6: a /clear whose new id has not shown yet, then a reload while a
  // ping's first request is in flight.
  test('R2P6 after a /clear, the old copy does not retry a refused write over the state a new copy claimed', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], stepMs: 3 * SECOND })
    await at(w, 274 * SECOND)
    const pending = step($, 'ping-1', 0)
    await w.clock.advance(SECOND)
    await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } } as Parameters<typeof $.session.end>[0])
    const claimed = claimByNewCopy(w)
    await w.clock.advance(2 * SECOND)
    await pending
    expect(w.state.get(CORE_AT)).toEqual(claimed)
    await at(w, 300 * SECOND)
    expect(w.state.get(CORE_AT)).toEqual(claimed)
    expect(pingLines(logLines(w))).toEqual([])
  })

  // the new id shows before the new copy starts: the new copy does not resume
  // the old session's state and writes a fresh one; the old copy then sees the
  // new id at its tick.
  test('after a /clear, an old copy that takes the new id does not write over the fresh state a new copy wrote', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 100 * SECOND)
    await endSession($, w, 'clear', 'session-2')
    const claimed = claimByNewCopy(w, value => ({ ...value, session: 'session-2', helpers: {}, pings: {}, nextKey: 0 }))
    await at(w, 120 * SECOND)
    expect(w.state.get(CORE_AT)).toEqual(claimed)
    await at(w, 280 * SECOND)
    expect(w.state.get(CORE_AT)).toEqual(claimed)
    expect(w.spawns).toEqual([])
  })

  // the review's other place: the held events' write, refused after this copy's
  // own core write landed, because a new copy took the state in between and
  // wrote held events of its own.
  test("a refused write of the held events after another copy took the state keeps the other copy's held events", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 30 * SECOND, pingStart: 'none' })
    await at(w, 276 * SECOND)
    let claimed: { value: unknown; version: number } | null = null
    w.onStateSet = e => {
      if (claimed !== null || e.key !== 'held') return
      claimed = claimByNewCopy(w)
      handOverAs(w, { agents: { 'ping-9': [stepAt(275)] }, passed: ['ping-9'] })
    }
    await step($, 'ping-1', 0)
    w.onStateSet = undefined
    if (claimed === null) throw new Error('the held events were not written')
    expect(stepsOf(w, 'ping-1')).toHaveLength(1)
    expect(w.state.get(CORE_AT)).toEqual(claimed)
    const held = heldValue(w)
    expect(held?.agents['ping-9']).toEqual([stepAt(275)])
    // this copy's own step, and then its result, handed over.
    expect(held?.agents['ping-1']).toEqual([stepAt(276), resultAt(276)])
    expect([...(held?.passed ?? [])].sort()).toEqual(['ping-1', 'ping-9'])
  })

  // the same window, at a tick that delivers what an old copy handed over: the
  // core's state with the delivery landed before the new copy took the state,
  // so the new copy holds the ping as measured and never writes its line. this
  // copy writes it.
  test("a new copy that takes the state between a tick's core write and its held write: the delivered ping's line is written once", async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 272 * SECOND)
    handOverAs(w, { agents: { 'ping-1': [stepAt(271), resultAt(272)] }, passed: ['ping-1'] })
    const seen: { claimed?: { value: unknown; version: number } } = {}
    w.onStateSet = e => {
      if (seen.claimed !== undefined || e.key !== 'held') return
      seen.claimed = claimByNewCopy(w)
      handOverAs(w, { agents: { 'ping-9': [stepAt(274)] } })
    }
    // the tick at T0 + 275 s delivers ping-1's step and result.
    await at(w, 276 * SECOND)
    w.onStateSet = undefined
    const claimed = seen.claimed?.value as CoreState | undefined
    if (claimed === undefined) throw new Error('the held events were not written')
    expect(Object.values(claimed.pings).map(one => [one.pingId, one.measured])).toEqual([['ping-1', true]])
    expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome])).toEqual([['ping-1', 'reused']])
    // the new copy's held event stands.
    expect(heldValue(w)?.agents['ping-9']).toEqual([stepAt(274)])
  })
})

// ---------------------------------------------------------------------------
// C6: held events reach the core in the order they came (R2P3).

describe('C6 held events in order', () => {
  test('R2P3 a held step at T0+276 s and its result after its request: the line carries the step time', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 15 * SECOND, stepMs: 3 * SECOND })
    await at(w, 276 * SECOND)
    const pending = step($, 'ping-1', 0)
    await w.clock.advance(SECOND)
    await w.clock.advance(2 * SECOND)
    await pending
    await report($, w, 'ping-1')
    await at(w, 290 * SECOND)
    expect(pingLines(logLines(w)).map(one => [one.ping ?? null, one.outcome, one.requestAt ?? null, one.delayMs ?? null])).toEqual([
      ['ping-1', 'reused', T0 + 276 * SECOND, 6 * SECOND],
    ])
  })
})

// ---------------------------------------------------------------------------
// C9: a held first step takes its launch's effort, also when the spawn
// answers while the step's state is being written (R2P7, R2P7c).

describe('C9 the effort of a held first step', () => {
  test('R2P7 a held first step whose spawn answers during its state write goes out at the launch effort', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a', { effort: 'high' })], spawnAnswerMs: 8 * SECOND })
    // the tick at T0 + 275 s lists the fork; the spawn answers at T0 + 278 s.
    await at(w, 277 * SECOND)
    w.stateSetMs = 2 * SECOND
    const pending = step($, 'ping-1', 0, 'medium')
    for (let i = 0; i < 12; i++) await w.clock.advance(SECOND)
    w.stateSetMs = undefined
    await w.clock.advance(SECOND)
    await pending
    expect(stepsOf(w, 'ping-1').map(one => one.effort)).toEqual(['high'])
  })

  test('R2P7c the same held first step with instant state writes goes out at the launch effort', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a', { effort: 'high' })], spawnAnswerMs: 8 * SECOND })
    await at(w, 277 * SECOND)
    const pending = step($, 'ping-1', 0, 'medium')
    for (let i = 0; i < 13; i++) await w.clock.advance(SECOND)
    await pending
    expect(stepsOf(w, 'ping-1').map(one => one.effort)).toEqual(['high'])
  })
})

// ---------------------------------------------------------------------------
// C4: the ids whose index 0 passed are kept in $.state, so the rule holds
// across a reload (R2P8).

// a ping's first step at index 0 in a turn of its own: a second turn of the same agent.
async function turnStep($: Parameters<typeof step>[0], agentId: string, turnId: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: 2, agentId })
  let item = await stream.next()
  while (!item.done) item = await stream.next()
  return item.value
}

describe('C4 one request per ping, across a reload', () => {
  acrossReload(
    'R2P8 across a reload, a second turn of a ping that already ended makes no second request',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept })
      await at(w, 274 * SECOND)
      await step($, 'ping-1', 0)
      await report($, w, 'ping-1')
      await w.clock.advance(SECOND)
      expect(stepsOf(w, 'ping-1')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      // the kit raises events with origin 'engine': the first tick lists the
      // fork's row (spawnedBy), which owns it, as next.origin does at once live.
      await w.clock.advance(5 * SECOND)
      const second = await turnStep($, 'ping-1', 'another-turn')
      expect({ requests: stepsOf(w, 'ping-1').length, stopReason: second.stopReason }).toEqual({ requests: 0, stopReason: 'end_turn' })
    },
  )

  // the state holds the 500 latest ids.
  const EARLIER = Array.from({ length: 500 }, (_, n) => `earlier-${n}`)
  acrossReload(
    'the ids whose index 0 passed are kept in $.state, the 500 latest',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 20 * SECOND)
      // 500 pings of this session passed their index 0 before.
      handOverAs(w, { passed: EARLIER })
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await at(w, 274 * SECOND)
      await step($, 'ping-1', 0)
      expect(stepsOf(w, 'ping-1')).toHaveLength(1)
      expect(heldValue(w)?.passed).toEqual([...EARLIER.slice(1), 'ping-1'])
    },
  )
})

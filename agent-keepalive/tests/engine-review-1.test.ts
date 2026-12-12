// the wiring's first review: one test, or a few, for each of its findings, from
// the reviewers' reproductions. docs/design.md is the specification: "A ping's
// life", "Calibration", "State and reloads", and "Edge cases" → "From the first
// reviews" and "The wiring". each test names the finding it pins.
//
// the test kit raises every event with `next.origin` naming the engine, so an
// event of a ping is the plugin's here only once a tick lists the ping's row
// (spawnedBy) or the spawn answers. a ping whose events come before the core
// knows its id is therefore one whose row a tick listed but could not map: its
// row gives no startTime (pingStart 'none'), or the fixture's, ten minutes
// before any launch.
import { describe, expect, test } from 'claude-code/testing'
import type { Calibration, CoreState, LogRecord } from '../types'
import {
  LONG, PLUGIN, SECOND, SESSION, T0, acrossReload, at, coreState, endSession, logLines, logOf, pingOf, report, row, session, spawnsOf, stateOf, step,
} from './engine-harness'
import type { Kept, World } from './engine-harness'

const pingLines = (lines: LogRecord[]) => lines.filter(one => one.event === 'ping')
const stepsOf = (w: World, agentId: string) => w.steps.filter(one => one.agentId === agentId)
const stopsOf = (w: World) => w.tools.filter(one => one.tool === 'TaskStop').map(one => String(one.input.task_id))
// the events the plugin holds in $.state, by agent id.
const heldOf = (w: World): Record<string, unknown[]> => {
  const value = stateOf(w, 'held')?.value as { agents?: Record<string, unknown[]> } | null | undefined
  return value?.agents ?? {}
}
// the row of a started ping, as the engine lists it.
const rowOf = (w: World, agentId: string) => {
  const found = w.agents.find(one => one.id === agentId)
  if (found === undefined) throw new Error(`${agentId} is not listed`)
  return found
}
// a ping's first step at index 0 in a turn of its own: a second turn of the same agent.
async function turnStep($: Parameters<typeof step>[0], agentId: string, turnId: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: 2, agentId })
  let item = await stream.next()
  while (!item.done) item = await stream.next()
  return item.value
}

const LAUNCH = T0 + 270 * SECOND

// ---------------------------------------------------------------------------
// C1: a reload before the spawn answers loses the launch's mapping and its held
// events. the held events are kept in $.state, and a tick maps the id.

describe('C1 a reload before the spawn answers', () => {
  // the Codex seat's probe: the first step and its result come before the spawn
  // answers (at T0 + 278 s), then the reload; after it the ping reports. its
  // fixture row said the ping started ten minutes before its launch, a row the
  // core never maps ("From the first reviews"); here the row gives no startTime
  // until after the reload, so the events are held until a tick of the new copy
  // maps the id.
  acrossReload(
    'C1 the held first step and its result survive a reload: a tick maps the ping, and its line is reused with its id',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept, spawnAnswerMs: 8 * SECOND, pingStart: 'none' })
      await at(w, 276 * SECOND)
      await step($, 'ping-1', 0)
      expect(stepsOf(w, 'ping-1')).toHaveLength(1)
      expect(pingLines(logLines(w))).toHaveLength(0)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept, spawnAnswerMs: 8 * SECOND })
      const ended = await report($, w, 'ping-1')
      expect(typeof ended.consumed).toBe('string')
      expect(w.reports).toEqual([])
      // the engine lists the fork's start: a tick can map it now.
      rowOf(w, 'ping-1').startTime = LAUNCH
      await at(w, 335 * SECOND)
      expect(pingLines(logLines(w))).toEqual([expect.objectContaining({ ping: 'ping-1', outcome: 'reused', launchAt: LAUNCH, requestAt: T0 + 276 * SECOND })])
      expect(stopsOf(w)).toEqual([])
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    },
  )

  // the reload comes after the launch and before any event of the ping; after
  // it, a tick maps the ping from the list by its row's startTime.
  acrossReload(
    'C1 a ping whose spawn never answered in this copy is mapped by a tick from its row: its step and report reach the core',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept, spawnAnswerMs: 8 * SECOND, pingStart: 'spawn' })
      await at(w, 271 * SECOND)
      expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept, spawnAnswerMs: 8 * SECOND })
      await at(w, 276 * SECOND)
      expect(Object.values((coreState(w) as CoreState).pings).map(one => one.pingId)).toEqual(['ping-1'])
      await w.clock.advance(SECOND)
      await step($, 'ping-1', 0)
      await step($, 'ping-1', 1)
      await report($, w, 'ping-1')
      await at(w, 340 * SECOND)
      expect(stepsOf(w, 'ping-1').map(one => one.index)).toEqual([0])
      expect(pingLines(logLines(w))).toEqual([expect.objectContaining({ ping: 'ping-1', outcome: 'reused', launchAt: LAUNCH })])
      expect(stopsOf(w)).toEqual([])
    },
  )

  test('C1 held events are kept in $.state, and dropped at the ping\'s deadline when nothing mapped it', { timeoutMs: LONG }, async ($, on) => {
    // the spawn answers two minutes late, after the deadline (T0 + 330 s).
    const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 120 * SECOND, pingStart: 'none' })
    await at(w, 276 * SECOND)
    await step($, 'ping-1', 0)
    expect(Object.keys(heldOf(w))).toEqual(['ping-1'])
    await at(w, 335 * SECOND)
    expect(pingLines(logLines(w))).toEqual([expect.objectContaining({ outcome: 'failed', reason: 'deadline' })])
    expect(heldOf(w)).toEqual({})
    // the spawn's late answer and the ping's later events change nothing.
    await at(w, 400 * SECOND)
    await report($, w, 'ping-1')
    expect(pingLines(logLines(w))).toHaveLength(1)
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
  })
})

describe('C1 the wiring writes $.state only on the version it last read or wrote', () => {
  test('a write refused on its version is not retried, and leaves the state the other copy wrote', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 20 * SECOND)
    const held = stateOf(w, 'core')
    if (held === undefined) throw new Error('no state was written')
    // a new copy of the plugin, after a reload, writes its own state.
    const other = { ...(held.value as CoreState), nextKey: 99 }
    w.state.set(`${PLUGIN}/core/`, { value: other, version: held.version + 1 })
    // the ticks change the state (each one's time).
    await at(w, 60 * SECOND)
    expect(coreState(w)).toEqual(other)
    expect(w.stateRefusals.filter(one => one.key === 'core')).toHaveLength(1)
    // the copy that lost the state ticks no more: the other copy pings.
    await at(w, 280 * SECOND)
    expect(w.spawns).toEqual([])
    expect(coreState(w)).toEqual(other)
  })

  let before = 0
  acrossReload(
    'the new copy writes its state at its start, so a write on the version the old copy last saw is refused',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 275 * SECOND - 1)
      before = stateOf(w, 'core')?.version ?? 0
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      expect(stateOf(w, 'core')?.version).toBeGreaterThan(before)
      expect(Object.values((coreState(w) as CoreState).pings).map(one => one.pingId)).toEqual(['ping-1'])
    },
  )
})

// ---------------------------------------------------------------------------
// C2: sessions sharing the store write over each other's calibration. the
// stored ping time never moves later.

describe('C2 the stored calibration never moves later', () => {
  test("another session's earlier ping time, stored after this session read the store, is not written over", async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 274 * SECOND)
    // a session beside this one stores what it learned.
    w.store.set('calibration', { pingAfterMs: 240_000, delays: [], lateness: [] })
    await step($, pingOf(w, 'helper-a'), 0)
    const stored = w.store.get('calibration') as Calibration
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
  const sharing = (): Kept => ({ state: new Map(), files: new Map(), store: shared, agents: [], now: null, minted: 0 })
  const LEARNED: Calibration = { pingAfterMs: 255_000, delays: [3_000], lateness: [0] }

  test("session B: a ping time session A stored (255 s) is not moved later by B's writes, and B keeps its own", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], kept: sharing() })
    await at(w, 20 * SECOND)
    w.store.set('calibration', LEARNED)
    await at(w, 40 * SECOND)
    expect((w.store.get('calibration') as Calibration).pingAfterMs).toBeLessThanOrEqual(255_000)
    // a running session does not adopt another session's ping time.
    await at(w, 270 * SECOND - 1)
    expect(w.spawns).toEqual([])
    await at(w, 275 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    expect((w.store.get('calibration') as Calibration).pingAfterMs).toBeLessThanOrEqual(255_000)
  })

  test('session C, started after A and B: its first ping comes at the learned 255 s', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], kept: sharing() })
    await at(w, 255 * SECOND - 1)
    expect(w.spawns).toEqual([])
    await at(w, 260 * SECOND)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
  })

  // the save at the start of a resumed state writes the calibration too.
  acrossReload(
    'the save at the start of a resumed state does not move the stored ping time later',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 20 * SECOND)
      // another session stores an earlier ping time during the reload.
      kept.store.set('calibration', { pingAfterMs: 240_000, delays: [], lateness: [] })
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      expect((coreState(w) as CoreState).calibration.lateness.length).toBeGreaterThan(0)
      expect((w.store.get('calibration') as Calibration).pingAfterMs).toBeLessThanOrEqual(240_000)
      expect(w.storeSets.every(one => (one.value as Calibration).pingAfterMs <= 240_000)).toBe(true)
      // the resumed session keeps its own ping time.
      await at(w, 270 * SECOND - 1)
      expect(w.spawns).toEqual([])
      await at(w, 275 * SECOND - 1)
      expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    },
  )
})

// ---------------------------------------------------------------------------
// C3: many deadlines at once (the Claude seat's P1).

describe('C3 many deadlines at once', () => {
  test('three pings past their deadline on one tick: each is stopped once, with TaskStop and its own id', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b'), row('helper-c')] })
    await at(w, 275 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a', 'helper-b', 'helper-c'])
    const launchAt = w.spawns[0]?.at ?? 0
    await w.clock.set(launchAt + 55 * SECOND)
    expect(stopsOf(w)).toEqual([])
    await w.clock.set(launchAt + 65 * SECOND)
    expect(stopsOf(w).sort()).toEqual(['ping-1', 'ping-2', 'ping-3'])
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    await w.clock.set(launchAt + 90 * SECOND)
    expect(stopsOf(w)).toHaveLength(3)
  })
})

// ---------------------------------------------------------------------------
// C4: index 0 passes once per owned agent id (the Codex seat's two-turns probe).

describe('C4 one request per ping, across turns', () => {
  test("a second turn of a mapped ping makes no second request", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 274 * SECOND)
    const ping = pingOf(w, 'helper-a')
    await step($, ping, 0)
    const second = await turnStep($, ping, 'another-turn')
    expect(stepsOf(w, ping)).toHaveLength(1)
    expect(second.stopReason).toBe('end_turn')
    expect(second.toolUses).toEqual([])
  })

  test('a second turn of a ping the core does not know yet makes no second request', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 8 * SECOND })
    await at(w, 276 * SECOND)
    await step($, 'ping-1', 0)
    const second = await turnStep($, 'ping-1', 'another-turn')
    expect(stepsOf(w, 'ping-1')).toHaveLength(1)
    expect(second.stopReason).toBe('end_turn')
    // the held first step still reaches the core when the spawn answers.
    await at(w, 285 * SECOND)
    expect(pingLines(logLines(w))).toEqual([expect.objectContaining({ ping: 'ping-1', outcome: 'reused' })])
  })

  acrossReload(
    'across a reload, a second turn of a ping whose first step is held makes no second request',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept, spawnAnswerMs: 8 * SECOND, pingStart: 'none' })
      await at(w, 276 * SECOND)
      await step($, 'ping-1', 0)
      expect(stepsOf(w, 'ping-1')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const second = await turnStep($, 'ping-1', 'another-turn')
      expect(stepsOf(w, 'ping-1')).toEqual([])
      expect(second.stopReason).toBe('end_turn')
    },
  )

  acrossReload(
    'across a reload, a second turn of a ping the core knows makes no second request',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 276 * SECOND)
      await step($, pingOf(w, 'helper-a'), 0)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const second = await turnStep($, 'ping-1', 'another-turn')
      expect(stepsOf(w, 'ping-1')).toEqual([])
      expect(second.stopReason).toBe('end_turn')
    },
  )
})

// ---------------------------------------------------------------------------
// C5: a report of each status ends the ping in the core (the Claude seat's P2).

describe('C5 every report status ends the ping in the core', () => {
  for (const status of ['completed', 'failed', 'stopped'] as const) {
    test(`a ping that reports ${status} with no first step: an ended-early line at the next tick, and no ping in flight`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a')] })
      await at(w, 275 * SECOND - 1)
      const ping = pingOf(w, 'helper-a')
      await w.clock.advance(2 * SECOND)
      await report($, w, ping, status)
      expect(pingLines(logLines(w))).toEqual([])
      await at(w, 280 * SECOND)
      expect(pingLines(logLines(w))).toEqual([expect.objectContaining({ ping, outcome: 'failed', reason: 'ended-early' })])
      expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
    })
  }
})

// ---------------------------------------------------------------------------
// C6: held events reach the core in order (the Claude seat's P3).

describe('C6 held events, a report among them, reach the core in order', () => {
  test('step, its result, a later step and the report before the spawn answers: one reused line, no ended-early', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 8 * SECOND })
    await at(w, 276 * SECOND)
    await step($, 'ping-1', 0)
    const later = await step($, 'ping-1', 1)
    expect(later.stopReason).toBe('end_turn')
    const ended = await report($, w, 'ping-1')
    expect(typeof ended.consumed).toBe('string')
    expect(pingLines(logLines(w))).toEqual([])
    // the spawn answers at T0 + 278 s.
    await at(w, 285 * SECOND)
    expect(pingLines(logLines(w)).map(one => [one.ping, one.outcome, one.reason])).toEqual([['ping-1', 'reused', undefined]])
    expect(Object.keys((coreState(w) as CoreState).pings)).toEqual([])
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
    const ping = pingOf(w, 'helper-a')
    await w.clock.advance(2 * SECOND)
    await step($, ping, 0)
    expect(pingLines(logOf(w, 'session-2')).map(one => [one.session, one.ping, one.outcome])).toEqual([['session-2', ping, 'reused']])
    expect(pingLines(logOf(w, SESSION))).toEqual([])
    expect((coreState(w) as CoreState).session).toBe('session-2')
  })

  test('after /clear with the session state reset by the host, the state is saved again, on its new version, with the pings in flight', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 275 * SECOND - 1)
    const ping = pingOf(w, 'helper-a')
    await endSession($, w, 'clear', 'session-2')
    w.state.clear()
    await w.clock.advance(SECOND)
    await step($, ping, 0)
    await at(w, 285 * SECOND)
    const state = coreState(w) as CoreState
    expect(state.session).toBe('session-2')
    expect(state.helpers['helper-a']?.warm).toBe(true)
    expect(pingLines(logOf(w, 'session-2')).map(one => [one.ping, one.outcome])).toEqual([[ping, 'reused']])
  })

  test('a /clear whose host resets the state before the new id shows: the state is saved again, and takes the new id once it shows', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 100 * SECOND)
    await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } } as Parameters<typeof $.session.end>[0])
    w.state.clear()
    await at(w, 110 * SECOND)
    expect((coreState(w) as CoreState | undefined)?.session).toBe(SESSION)
    w.sessionId = 'session-2'
    await at(w, 275 * SECOND - 1)
    expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
    const state = coreState(w) as CoreState
    expect(state.session).toBe('session-2')
    expect(Object.values(state.pings).map(one => one.pingId)).toEqual([pingOf(w, 'helper-a')])
  })

  test('a session id that cannot be read at a tick does not stop the ticks', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    w.isSessionIdBroken = true
    await at(w, 275 * SECOND - 1)
    expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
  })

  acrossReload(
    'a reload after /clear resumes the state under the new id: the ping in flight is still owned, and no second ping launches',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 100 * SECOND)
      await endSession($, w, 'clear', 'session-2')
      await at(w, 275 * SECOND - 1)
      expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept, sessionId: 'session-2' })
      await w.clock.advance(2 * SECOND)
      await step($, 'ping-1', 0)
      await step($, 'ping-1', 1)
      expect(stepsOf(w, 'ping-1').map(one => one.index)).toEqual([0])
      await at(w, 290 * SECOND)
      expect(w.spawns).toEqual([])
      expect(pingLines(logOf(w, 'session-2')).map(one => [one.session, one.ping, one.outcome])).toEqual([['session-2', 'ping-1', 'reused']])
    },
  )
})

// ---------------------------------------------------------------------------
// C9: a held first step takes the effort of its launch, when the launch can be
// told (the Claude seat's P5).

describe("C9 the effort of a held first step", () => {
  test("one launch waiting for its spawn's answer: the held first step goes out at the launch's effort", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a', { effort: 'high' })], spawnAnswerMs: 8 * SECOND })
    await at(w, 276 * SECOND)
    await step($, 'ping-1', 0, 'medium')
    expect(stepsOf(w, 'ping-1').map(one => one.effort)).toEqual(['high'])
  })

  test("two launches waiting: each held first step takes the effort of the launch its row's parentId names", async ($, on) => {
    const w = await session($, on, {
      agents: [row('helper-a', { effort: 'low' }), row('helper-b', { effort: 'high' })],
      spawnAnswerMs: 8 * SECOND,
    })
    await at(w, 276 * SECOND)
    expect(w.spawns.map(one => [one.parentAgentId, one.agentId])).toEqual([['helper-a', 'ping-1'], ['helper-b', 'ping-2']])
    await step($, 'ping-2', 0, 'medium')
    await step($, 'ping-1', 0, 'medium')
    expect(stepsOf(w, 'ping-2').map(one => one.effort)).toEqual(['high'])
    expect(stepsOf(w, 'ping-1').map(one => one.effort)).toEqual(['low'])
  })
})

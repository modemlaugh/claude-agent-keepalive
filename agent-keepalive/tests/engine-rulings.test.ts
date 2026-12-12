// the wiring's rulings: docs/design.md, "Edge cases", "The wiring", and the
// last paragraph of "A ping's life" (events before the spawn answers). each
// test pins one ruling the other engine tests leave open. most run on the
// shared harness; three need an engine answer the harness does not give (a
// spawn result with neither an agent id nor a refusal, a spawn that answers
// late, a log file that cannot be read), and run on the small session below,
// made for this file alone.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On, TurnStepResult } from 'claude-code'
import type { Calibration, CoreState, LogRecord } from '../types'
import {
  DATA, LOG, OPUS, PLUGIN, REUSED, SECOND, SESSION, T0, acrossReload, at, coreState, logLines, pingOf, row, session, spawnsOf, step,
} from './engine-harness'
import type { Kept } from './engine-harness'

// the state a reload keeps, empty: a session that starts on it is no reload.
const fresh = (): Kept => ({ state: new Map(), files: new Map(), store: new Map(), agents: [], now: null, minted: 0 })

const STORED: Calibration = { pingAfterMs: 250_000, delays: [], lateness: [] }

describe('the calibration in $.store (The wiring: the key `calibration`)', () => {
  test('a calibration stored under `calibration` sets the ping time: the launch comes at T0 + 250 s', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], store: { calibration: STORED } })
    await at(w, 250 * SECOND - 1)
    expect(w.spawns).toEqual([])
    await at(w, 255 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
  })

  test('a calibration stored under another key is not read: the launch comes at T0 + 270 s', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], store: { 'keepalive-calibration': STORED } })
    await at(w, 270 * SECOND - 1)
    expect(w.spawns).toEqual([])
    await at(w, 275 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
  })

  test('each value set in the store is a plain Calibration under `calibration`, set again after each change', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    // the second tick records the first lateness sample: a change.
    await at(w, 20 * SECOND)
    expect(w.storeSets.length).toBeGreaterThan(0)
    for (const set of w.storeSets) {
      expect(set.key).toBe('calibration')
      expect(Object.keys(set.value as object).sort()).toEqual(['delays', 'lateness', 'pingAfterMs'])
    }
    const last = w.storeSets.at(-1)?.value as Calibration
    expect(last.lateness.length).toBeGreaterThan(0)
    expect(last).toEqual((coreState(w) as CoreState).calibration)
  })
})

// a state another session left in $.state: helper-a with a ping in flight
// (ping-9, launched at T0, so its deadline comes at T0 + 60 s) and a ping time
// of 200 s.
function foreignState(): CoreState {
  return {
    v: 1,
    session: 'session-0',
    helpers: {
      'helper-a': { id: 'helper-a', gen: T0, base: T0, model: OPUS, ttl: '5m', spent: 0, pings: 1, launchFailures: 0, warm: false, logged: [] },
    },
    pings: {
      'launch-0': { key: 'launch-0', pingId: 'ping-9', helperId: 'helper-a', gen: T0, base: T0, launchAt: T0, latenessMs: 0, measured: false, logged: false },
    },
    calibration: { pingAfterMs: 200_000, delays: [], lateness: [] },
    backoffUntil: 0,
    backoffMs: 0,
    lastTickAt: T0,
    nextKey: 1,
  }
}

describe('a state from another session (The wiring)', () => {
  test('is not resumed: the session starts afresh with the stored calibration, and does not own or stop the old ping', async ($, on) => {
    const kept = fresh()
    kept.state.set(`${PLUGIN}/core/`, { value: foreignState(), version: 1 })
    const w = await session($, on, { agents: [row('helper-a')], store: { calibration: STORED }, kept })
    // the old state's deadline (T0 + 60 s) and ping time (T0 + 200 s) pass.
    await at(w, 250 * SECOND - 1)
    expect(w.tools.filter(one => one.tool === 'TaskStop'), 'the old ping is not stopped').toEqual([])
    expect(w.spawns, 'no launch at the old ping time').toEqual([])
    // the stored ping time, 250 s.
    await at(w, 255 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    const state = coreState(w) as CoreState
    expect(state.session).toBe(SESSION)
    expect(Object.values(state.pings).map(one => one.pingId)).toEqual([pingOf(w, 'helper-a')])
    // the old ping is not this session's: its later request reaches the engine.
    await step($, 'ping-9', 1)
    expect(w.steps.filter(one => one.agentId === 'ping-9').map(one => one.index)).toEqual([1])
  })
})

describe('the effort after a reload (The wiring)', () => {
  // the reload comes after the launch and before the ping's first request.
  acrossReload(
    "a ping's first step after a reload passes with the engine's own effort, and the ping is still bound to one step",
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a', { effort: 'high' })], kept })
      await at(w, 275 * SECOND - 1)
      expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const ping = 'ping-1'
      await w.clock.advance(2 * SECOND)
      await step($, ping, 0, 'low')
      await step($, ping, 1)
      expect(w.steps.filter(one => one.agentId === ping).map(one => [one.index, one.effort])).toEqual([[0, 'low']])
    },
  )
})

describe('the log file (The wiring)', () => {
  test('a write keeps the last 5000 lines of the file', async ($, on) => {
    const kept = fresh()
    const old = Array.from({ length: 5000 }, (_, n) => JSON.stringify({ v: 1, old: n }))
    kept.files.set(LOG, `${old.join('\n')}\n`)
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept })
    await at(w, 275 * SECOND - 1)
    await w.clock.advance(2 * SECOND)
    await step($, pingOf(w, 'helper-a'), 0)
    const lines = logLines(w) as (LogRecord & { old?: number })[]
    expect(lines).toHaveLength(5000)
    const added = lines.filter(one => one.old === undefined)
    expect(added.map(one => one.event)).toContain('ping')
    expect(lines.at(-1)?.event).toBe('ping')
    // the oldest lines went, as many as were added.
    expect(lines[0]?.old).toBe(added.length)
    expect(lines[5000 - added.length - 1]?.old).toBe(4999)
  })
})

// ---------------------------------------------------------------------------
// a small session of this file's own: the engine beneath the plugin, with the
// spawn's answer and the reads of files the test's to set.

type Bare = {
  clock: ReturnType<typeof mock.clock>
  agents: AgentInfo[]
  spawns: { parentAgentId: unknown }[]
  steps: { agentId?: string; index: number; at: number }[]
  tools: { tool: string; agentId?: string }[]
  files: Map<string, string>
  writes: { path: string; text: string }[]
  toasts: string[]
}

type BareOptions = {
  agents: AgentInfo[]
  // what the engine answers a spawn: the agent it started is listed when the
  // answer names one.
  spawnAnswer: (n: number) => Record<string, unknown>
  files?: Record<string, string>
  // paths whose reads fail, though the file is there.
  unreadable?: string[]
  // how long the engine takes to answer a spawn, after it lists the agent.
  spawnAnswerMs?: number
}

async function bareSession($: Engine, on: On, options: BareOptions): Promise<Bare> {
  const w: Bare = {
    clock: mock.clock(on, { now: T0 }),
    agents: options.agents,
    spawns: [],
    steps: [],
    tools: [],
    files: new Map(Object.entries(options.files ?? {})),
    writes: [],
    toasts: [],
  }
  const store = new Map<string, unknown>()
  const state = new Map<string, { value: unknown; version: number }>()
  const unreadable = new Set(options.unreadable ?? [])
  mock.env(on, {})
  on('session.id', () => ({ value: SESSION }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_CODE_SESSION_ID: SESSION } }))
  on('agent.list', () => ({ value: w.agents.map(one => ({ ...one })) }))
  on('agent.limits', () => ({ value: { concurrent: 20, depth: 3, isBackgroundEnabled: true } }))
  on('agent.spawn', async (_$, e) => {
    const input = e as unknown as Record<string, unknown>
    w.spawns.push({ parentAgentId: input.parentAgentId })
    const answer = options.spawnAnswer(w.spawns.length)
    const result = answer.result as { agentId?: unknown } | undefined
    if (typeof result?.agentId === 'string') {
      const parent = typeof input.parentAgentId === 'string' ? input.parentAgentId : undefined
      w.agents.push(row(result.agentId, { status: 'running', at: null, parentId: parent, spawnedBy: PLUGIN, type: 'fork' }))
    }
    if (options.spawnAnswerMs !== undefined) await w.clock.sleep(options.spawnAnswerMs)
    return answer as never
  })
  on('turn.step', async function* (_$, e) {
    w.steps.push({ agentId: e.agentId, index: e.index, at: w.clock.now() })
    const result: TurnStepResult = { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: REUSED }
    return result
  })
  on('tool.call', (_$, e) => {
    const input = e as unknown as Record<string, unknown>
    w.tools.push({ tool: e.tool, agentId: typeof input.agentId === 'string' ? input.agentId : undefined })
    return { result: 'ok' } as never
  })
  on('agent.report', (_$, e) => ({ text: e.text }))
  on('ui.toast', (_$, e) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('fs.write', (_$, e) => {
    w.files.set(e.path, e.text)
    w.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('fs.read', (_$, e) => {
    if (unreadable.has(e.path)) throw new Error(`EACCES: permission denied, open '${e.path}'`)
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${e.path}'`)
    return { value: text }
  })
  on('fs.exists', (_$, e) => ({ value: w.files.has(e.path) }))
  on('fs.list', (_$, e) => {
    throw new Error(`ENOENT: no such file or directory, scandir '${e.path}'`)
  })
  on('store.get', (_$, e) => ({ value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    store.set(e.key, JSON.parse(JSON.stringify(e.value)) as unknown)
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  const at = (e: { plugin: string; key: string; id?: string }) => `${e.plugin}/${e.key}/${e.id ?? ''}`
  on('state.get', (_$, e) => ({ value: state.get(at(e)) ?? { value: undefined, version: 0 } }) as never)
  on('state.set', (_$, e) => {
    const version = (state.get(at(e))?.version ?? 0) + 1
    state.set(at(e), { value: JSON.parse(JSON.stringify(e.value)) as unknown, version })
    return { value: { isSet: true, version } } as never
  })
  await $.session.start({ cwd: '/projects/demo', surface: 'terminal', isInteractive: true })
  return w
}

const linesOf = (text: string): LogRecord[] =>
  text
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as LogRecord)

describe('a spawn result with neither an agent id nor a refusal (The wiring)', () => {
  test('is a failed launch with reason launch-error, and starts the back-off', async ($, on) => {
    // helper-b's ping time comes 10 s into the back-off.
    const w = await bareSession($, on, {
      agents: [row('helper-a'), row('helper-b', { at: T0 + 10 * SECOND })],
      spawnAnswer: n => (n === 1 ? { model: OPUS } : { model: OPUS, agentId: `ping-${n}`, result: { agentId: `ping-${n}` } }),
    })
    await w.clock.set(T0 + 275 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    await w.clock.set(T0 + 300 * SECOND - 1)
    expect(w.spawns.map(one => one.parentAgentId), 'no launch during the back-off').toEqual(['helper-a'])
    const pings = linesOf(w.files.get(LOG) ?? '').filter(one => one.event === 'ping')
    expect(pings).toEqual([expect.objectContaining({ helper: 'helper-a', gen: T0, outcome: 'failed', reason: 'launch-error' })])
    expect(pings[0]?.ping).toBeUndefined()
  })
})

describe('a log file that cannot be read (The wiring)', () => {
  test('counts as empty: the write holds the new lines alone, and no toast', async ($, on) => {
    const w = await bareSession($, on, {
      agents: [row('helper-a')],
      spawnAnswer: n => ({ model: OPUS, agentId: `ping-${n}`, result: { agentId: `ping-${n}` } }),
      files: { [LOG]: `${JSON.stringify({ v: 1, old: 0 })}\n` },
      unreadable: [LOG],
    })
    await w.clock.set(T0 + 275 * SECOND - 1)
    await w.clock.advance(2 * SECOND)
    const ping = w.agents.find(one => one.spawnedBy === PLUGIN)?.id
    if (ping === undefined) throw new Error('no ping was started')
    await step($, ping, 0)
    const written = w.writes.filter(one => one.path === LOG)
    expect(written.length).toBeGreaterThan(0)
    const lines = linesOf(written.at(-1)?.text ?? '') as (LogRecord & { old?: number })[]
    expect(lines.filter(one => one.old !== undefined)).toEqual([])
    expect(lines.map(one => one.event)).toContain('ping')
    expect(w.toasts).toEqual([])
  })
})

describe("a ping's events before its spawn answers (A ping's life)", () => {
  test('are enforced at once, and reach the core in order once the spawn answers: the ping line carries the first step', async ($, on) => {
    // the engine lists the ping at once, and answers the spawn 8 s later; the
    // tick between reads the list.
    const w = await bareSession($, on, {
      agents: [row('helper-a')],
      spawnAnswer: n => ({ model: OPUS, agentId: `ping-${n}`, result: { agentId: `ping-${n}` } }),
      spawnAnswerMs: 8 * SECOND,
    })
    await w.clock.set(T0 + 276 * SECOND)
    expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-a'])
    const ping = 'ping-1'
    const launchAt = T0 + 270 * SECOND
    // the ping's steps and a tool call, before the spawn answers.
    await step($, ping, 0)
    const requestAt = w.clock.now()
    const later = await step($, ping, 1)
    expect(later.stopReason).toBe('end_turn')
    const refused = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: ping } as Parameters<Engine['tool']['call']>[0])
    expect(('deny' in refused && typeof refused.deny === 'string') || refused.isError === true).toBe(true)
    expect(w.steps.filter(one => one.agentId === ping).map(one => one.index)).toEqual([0])
    expect(w.tools.filter(one => one.agentId === ping)).toEqual([])
    expect(linesOf(w.files.get(LOG) ?? '').filter(one => one.event === 'ping')).toEqual([])
    // the spawn answers at T0 + 278 s: the held step reaches the core.
    await w.clock.set(T0 + 285 * SECOND)
    const pings = linesOf(w.files.get(LOG) ?? '').filter(one => one.event === 'ping')
    expect(pings).toEqual([expect.objectContaining({ ping, outcome: 'reused', launchAt, requestAt, delayMs: requestAt - launchAt })])
  })
})

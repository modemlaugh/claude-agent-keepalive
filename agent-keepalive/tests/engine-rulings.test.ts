// the wiring's rulings: docs/design.md, "Edge cases", "The wiring". each test
// pins one ruling the other engine tests leave open. most run on the shared
// harness; one needs an engine answer the harness does not give (a log file
// that cannot be read), and runs on the small session below, made for this file
// alone.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import type { Calibration, CoreState, LogRecord } from '../types'
import { DATA, LOG, OPUS, PLUGIN, REUSED, SECOND, SESSION, T0, answer, at, coreState, emptyReply, logLines, row, session } from './engine-harness'
import type { Kept } from './engine-harness'

// the state a reload keeps, empty: a session that starts on it is no reload.
const fresh = (): Kept => ({ state: new Map(), files: new Map(), store: new Map(), agents: [], now: null })

const STORED: Calibration = { pingAfterMs: 250_000, delays: [], lateness: [] }

describe('the calibration in $.store (The wiring: the key `calibration-from`)', () => {
  test('a calibration stored under `calibration-from` sets the ping time: the launch comes at T0 + 250 s', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], store: { 'calibration-from': STORED } })
    await at(w, 250 * SECOND - 1)
    expect(w.calls).toEqual([])
    await at(w, 255 * SECOND - 1)
    expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
  })

  // `calibration` is the key of 0.1.x.
  for (const key of ['keepalive-calibration', 'calibration']) test(`a calibration stored under another key is not read: the launch comes at T0 + 270 s (${key})`, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')], store: { [key]: STORED } })
    await at(w, 270 * SECOND - 1)
    expect(w.calls).toEqual([])
    await at(w, 275 * SECOND - 1)
    expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
  })

  test('each value set in the store is a plain Calibration under `calibration-from`, set again after each change', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    // the second tick records the first lateness sample: a change.
    await at(w, 20 * SECOND)
    expect(w.storeSets.length).toBeGreaterThan(0)
    for (const set of w.storeSets) {
      expect(set.key).toBe('calibration-from')
      expect(Object.keys(set.value as object).sort()).toEqual(['delays', 'lateness', 'pingAfterMs'])
    }
    const last = w.storeSets.at(-1)?.value as Calibration
    expect(last.lateness.length).toBeGreaterThan(0)
    expect(last).toEqual((coreState(w) as CoreState).calibration)
  })
})

// a state another session left in $.state: helper-a with a ping in flight
// (launched at T0, so its deadline comes at T0 + 60 s) and a ping time of
// 200 s.
function foreignState(): CoreState {
  return {
    v: 2,
    session: 'session-0',
    helpers: {
      'helper-a': { id: 'helper-a', gen: T0, base: T0, model: OPUS, ttl: '5m', spent: 0, pings: 1, warm: false, logged: [] },
    },
    pings: {
      'helper-a@1000000': { id: 'helper-a@1000000', helperId: 'helper-a', gen: T0, base: T0, launchAt: T0, latenessMs: 0 },
    },
    calibration: { pingAfterMs: 200_000, delays: [], lateness: [] },
    backoffUntil: 0,
    backoffMs: 0,
    lastTickAt: T0,
  }
}

describe('a state from another session (The wiring)', () => {
  test('is not resumed: the session starts afresh with the stored calibration, and does not log the old ping', async ($, on) => {
    const kept = fresh()
    kept.state.set(`${PLUGIN}/core/`, { value: foreignState(), version: 1 })
    const w = await session($, on, { agents: [row('helper-a')], store: { 'calibration-from': STORED }, kept })
    answer(w, 'helper-a', 'held')
    // the old state's deadline (T0 + 60 s) and ping time (T0 + 200 s) pass.
    await at(w, 250 * SECOND - 1)
    expect(logLines(w).filter(one => one.event === 'ping'), 'no line of the old ping').toEqual([])
    expect(w.calls, 'no launch at the old ping time').toEqual([])
    // the stored ping time, 250 s.
    await at(w, 255 * SECOND - 1)
    expect(w.calls.map(one => [one.helperId, one.at])).toEqual([['helper-a', 1_250_000]])
    const state = coreState(w) as CoreState
    expect(state.session).toBe(SESSION)
    expect(Object.keys(state.pings)).toEqual(['helper-a@1250000'])
  })
})

describe('the log file (The wiring)', () => {
  test('a write keeps the last 5000 lines of the file', async ($, on) => {
    const kept = fresh()
    const old = Array.from({ length: 5000 }, (_, n) => JSON.stringify({ v: 1, old: n }))
    kept.files.set(LOG, `${old.join('\n')}\n`)
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept })
    await at(w, 275 * SECOND - 1)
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
// reads of files the test's to set.

type Bare = {
  clock: ReturnType<typeof mock.clock>
  files: Map<string, string>
  writes: { path: string; text: string }[]
  toasts: string[]
}

type BareOptions = {
  agents: AgentInfo[]
  files?: Record<string, string>
  // paths whose reads fail, though the file is there.
  unreadable?: string[]
}

async function bareSession($: Engine, on: On, options: BareOptions): Promise<Bare> {
  const w: Bare = {
    clock: mock.clock(on, { now: T0 }),
    files: new Map(Object.entries(options.files ?? {})),
    writes: [],
    toasts: [],
  }
  const store = new Map<string, unknown>()
  const state = new Map<string, { value: unknown; version: number }>()
  const unreadable = new Set(options.unreadable ?? [])
  mock.env(on, {})
  on('session.version', () => ({ value: { version: '2.1.354', base: '2.1.354' } }))
  on('session.id', () => ({ value: SESSION }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_CODE_SESSION_ID: SESSION } }))
  on('agent.list', () => ({ value: options.agents.map(one => ({ ...one })) }))
  on('model.complete', () => emptyReply(REUSED) as never)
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

describe('a log file that cannot be read (The wiring)', () => {
  test('counts as empty: the write holds the new lines alone, and no toast', async ($, on) => {
    const w = await bareSession($, on, {
      agents: [row('helper-a')],
      files: { [LOG]: `${JSON.stringify({ v: 1, old: 0 })}\n` },
      unreadable: [LOG],
    })
    await w.clock.set(T0 + 275 * SECOND - 1)
    const written = w.writes.filter(one => one.path === LOG)
    expect(written.length).toBeGreaterThan(0)
    const lines = linesOf(written.at(-1)?.text ?? '') as (LogRecord & { old?: number })[]
    expect(lines.filter(one => one.old !== undefined)).toEqual([])
    expect(lines.map(one => one.event)).toContain('ping')
    expect(w.toasts).toEqual([])
  })
})

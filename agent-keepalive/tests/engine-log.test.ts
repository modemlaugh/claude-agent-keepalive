// the log: docs/design.md, "The log". one JSON object a line in
// <CLAUDE_PLUGIN_DATA>/logs/<session id>.jsonl; names and numbers only; a
// ping line when its outcome is known; the first failed write in a session
// shows a toast, and the plugin keeps working.
import { describe, expect, test } from 'claude-code/testing'
import { PING_PROMPT } from '../hooks/core'
import { DATA, LOG, LONG, OPUS, REUSED, SECOND, SESSION, T0, answer, answered, apiError, at, callsOf, emptyReply, logLines, release, row, session, thrown, toolCall } from './engine-harness'

describe('the log', () => {
  test("a ping line at the ping's result, with the helper's tool call in progress; lines accumulate across pings", { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    // helper-a starts a long command in the background, and the engine holds
    // it while it runs.
    let open = () => undefined as void
    w.gates.set('helper-a', new Promise<void>(resolve => (open = resolve)))
    await at(w, 100 * SECOND)
    const running = toolCall($, 'helper-a', { tool: 'Bash', command: 'make test', timeout: 600_000, run_in_background: true })
    await w.clock.settle()

    await at(w, 275 * SECOND - 1)
    const after = logLines(w).filter(one => one.event === 'ping')
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({
      v: 1,
      event: 'ping',
      session: SESSION,
      helper: 'helper-a',
      gen: T0,
      model: OPUS,
      ttl: '5m',
      ping: 'helper-a@1270000',
      outcome: 'reused',
      read: 99_000,
      write: 500,
      input: 500,
      output: 10,
      pendingTool: 'Bash',
      pendingTimeoutMs: 600_000,
      pendingBackground: true,
    })

    // the next ping: 270 s after the first one's start, which renewed the cache.
    await at(w, 545 * SECOND - 1)
    const pings = logLines(w).filter(one => one.event === 'ping')
    expect(pings.map(one => one.ping)).toEqual(['helper-a@1270000', 'helper-a@1540000'])
    expect(pings[0]).toEqual(after[0])

    const text = w.files.get(LOG) ?? ''
    expect(text).not.toContain(PING_PROMPT)
    expect(text).not.toContain('single word ok')
    expect(text).not.toContain('make test')

    open()
    await running
  })

  test('a failed write: one toast for the session, and later pings still launch', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], isWriteBroken: true })
    await at(w, 545 * SECOND - 1)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000, 1_540_000])
    expect(w.writes).toEqual([])
    expect(w.toasts).toEqual(['agent-keepalive could not write its log; it keeps working'])
  })

  test('at a start, the log files older than 30 days are removed, and nothing else', async ($, on) => {
    const limit = T0 - 30 * 86_400 * SECOND
    const entry = (name: string, mtimeMs: number, kind = 'file') => ({ name, kind, size: 4, mtimeMs, isLink: false })
    const entries = [
      entry('old.jsonl', limit - SECOND),
      entry('young.jsonl', limit + SECOND),
      entry('old.txt', limit - SECOND),
      entry('folder.jsonl', limit - SECOND, 'dir'),
    ]
    const removed: unknown[] = []
    on('*', (_$, e, next) => {
      if (next.event === 'fs.list') return { value: entries } as never
      if (next.event !== 'fs.remove') return next(e)
      removed.push((e as unknown as { path: string }).path)
      return { value: undefined } as never
    })
    const w = await session($, on)
    await w.clock.settle()
    expect(removed).toEqual([`${DATA}/logs/old.jsonl`])
  })

  test("no log line, state value or store value holds the ping's prompt or the reply's text", { timeoutMs: LONG }, async ($, on) => {
    const secret = 'zebra-7f3'
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a'), row('helper-b'), row('helper-c')] })
    answer(w, 'helper-a', answered(REUSED, { text: secret, content: [{ type: 'text', text: secret }] }))
    answer(w, 'helper-b', thrown(secret))
    answer(w, 'helper-c', apiError(secret))
    await at(w, 275 * SECOND)
    const kinds = logLines(w).filter(one => one.event !== 'calibrate').map(one => [one.helper, one.event, one.outcome ?? one.reason])
    expect(kinds).toContainEqual(['helper-a', 'ping', 'reused'])
    expect(kinds).toContainEqual(['helper-b', 'skip', 'refused'])
    expect(kinds).toContainEqual(['helper-c', 'ping', 'failed'])
    expect(w.stateSets.length).toBeGreaterThan(0)
    expect(w.storeSets.length).toBeGreaterThan(0)
    const places = { log: [...w.files.values()], state: w.stateSets.map(one => JSON.stringify(one.value)), store: w.storeSets.map(one => JSON.stringify(one.value)) }
    const found = Object.entries(places).flatMap(([place, texts]) =>
      [secret, 'automated keepalive check', 'single word ok'].filter(text => texts.some(one => one.includes(text))).map(text => [place, text]),
    )
    expect(found).toEqual([])
  })

  test('a result is saved in the state, then in the store, then in the log', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272 * SECOND)
    const before = w.engineCalls.length
    await release(w, 'helper-a', emptyReply(REUSED))
    const saves = w.engineCalls.slice(before).filter(one => one === 'state.set' || one === 'store.set' || one === 'fs.write')
    expect([...new Set(saves)]).toEqual(['state.set', 'store.set', 'fs.write'])
  })
})

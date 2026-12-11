// the log: docs/design.md, "The log". one JSON object a line in
// <CLAUDE_PLUGIN_DATA>/logs/<session id>.jsonl; names and numbers only; a
// ping line when its outcome is known; the first failed write in a session
// shows a toast, and the plugin keeps working.
import { describe, expect, test } from 'claude-code/testing'
import { PING_PROMPT } from '../hooks/core'
import { LOG, LONG, OPUS, SECOND, SESSION, T0, at, logLines, pingOf, report, row, runPing, session, step, toolCall } from './engine-harness'

describe('the log', () => {
  test("a ping line at the first step's result, with the helper's tool call in progress; lines accumulate across pings", { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    // helper-a starts a long command in the background, and the engine holds
    // it while it runs.
    let open = () => undefined as void
    w.gates.set('helper-a', new Promise<void>(resolve => (open = resolve)))
    await at(w, 100 * SECOND)
    const running = toolCall($, 'helper-a', { tool: 'Bash', command: 'make test', timeout: 600_000, run_in_background: true })
    await w.clock.settle()

    await at(w, 275 * SECOND - 1)
    const first = pingOf(w, 'helper-a')
    await w.clock.advance(2 * SECOND)
    await step($, first, 0)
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
      ping: first,
      outcome: 'reused',
      read: 99_000,
      write: 500,
      input: 500,
      output: 10,
      pendingTool: 'Bash',
      pendingTimeoutMs: 600_000,
      pendingBackground: true,
    })
    await step($, first, 1)
    await w.clock.advance(SECOND)
    await report($, w, first)

    // the next ping: 270 s after the first one's request, which renewed the cache.
    await at(w, 555 * SECOND - 1)
    const second = pingOf(w, 'helper-a', 2)
    await runPing($, w, second)
    const pings = logLines(w).filter(one => one.event === 'ping')
    expect(pings.map(one => one.ping)).toEqual([first, second])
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
    await at(w, 275 * SECOND - 1)
    await runPing($, w, pingOf(w, 'helper-a'))
    await at(w, 555 * SECOND - 1)
    const second = pingOf(w, 'helper-a', 2)
    await runPing($, w, second)
    expect(w.steps.filter(one => one.agentId === second && one.index > 0), 'the plugin still ends its steps').toEqual([])
    expect(w.writes).toEqual([])
    expect(w.toasts).toHaveLength(1)
  })
})

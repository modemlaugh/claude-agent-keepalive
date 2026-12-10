// a ping's life once it launched: docs/design.md, "A ping's life" (3. One
// step, 4. No tools, 5. The report, 6. The deadline). the ping is a fork
// of helper-a, launched at the first tick at or after T0 + 270 s.
import { describe, expect, test } from 'claude-code/testing'
import { REUSED, SECOND, T0, at, pingOf, report, row, session, step, toolCall } from './engine-harness'

const launched = async (...args: Parameters<typeof session>) => {
  const w = await session(...args)
  await at(w, 275 * SECOND - 1)
  return { w, ping: pingOf(w, 'helper-a') }
}

describe('one step (A ping\'s life, 3)', () => {
  test("the ping's first request reaches the engine at the helper's effort; a later one is ended with no request", async ($, on) => {
    const { w, ping } = await launched($, on, { agents: [row('helper-a', { effort: 'high' })] })
    await w.clock.advance(2 * SECOND)
    const first = await step($, ping, 0, 'medium')
    expect(w.steps.filter(one => one.agentId === ping)).toEqual([{ agentId: ping, index: 0, effort: 'high', at: w.clock.now() }])
    // the engine's answer passes back up as it came.
    expect(first.usage).toEqual(REUSED)
    const second = await step($, ping, 1)
    expect(w.steps.filter(one => one.agentId === ping && one.index === 1), 'the second request never reached the engine').toEqual([])
    expect(second.stopReason).toBe('end_turn')
    expect(second.toolUses).toEqual([])
    expect(second.usage ?? null).toBeNull()
    // and so every later one.
    const third = await step($, ping, 2)
    expect(w.steps.filter(one => one.agentId === ping && one.index > 0)).toEqual([])
    expect(third.stopReason).toBe('end_turn')
    expect(third.toolUses).toEqual([])
  })

  // a control: passes on a plugin that registers nothing.
  test("a helper's own requests reach the engine untouched", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a', { effort: 'high' })] })
    await at(w, 275 * SECOND - 1)
    const result = await step($, 'helper-a', 1, 'low')
    expect(w.steps.filter(one => one.agentId === 'helper-a')).toEqual([{ agentId: 'helper-a', index: 1, effort: 'low', at: T0 + 275 * SECOND - 1 }])
    expect(result.stopReason).toBe('tool_use')
  })
})

describe("no tools (A ping's life, 4)", () => {
  test("every tool call of the ping is refused, and a helper's own goes through untouched", async ($, on) => {
    const { w, ping } = await launched($, on, { agents: [row('helper-a')] })
    await w.clock.advance(2 * SECOND)
    await step($, ping, 0)
    const refused = await toolCall($, ping, { tool: 'Bash', command: 'rm -rf build' })
    const other = await toolCall($, ping, { tool: 'Read', file_path: '/projects/demo/README.md' })
    expect(w.tools.filter(one => one.agentId === ping), "the ping's calls never reached the engine").toEqual([])
    for (const result of [refused, other]) {
      const isRefused = ('deny' in result && typeof result.deny === 'string') || result.isError === true
      expect(isRefused, `refused: ${JSON.stringify(result)}`).toBe(true)
    }
    const own = await toolCall($, 'helper-a', { tool: 'Bash', command: 'ls' })
    expect(w.tools.filter(one => one.agentId === 'helper-a').map(one => [one.tool, one.input.command])).toEqual([['Bash', 'ls']])
    expect(own).toMatchObject({ result: 'ok' })
  })
})

describe("the report (A ping's life, 5)", () => {
  test("the ping's report is consumed; a helper's own passes through unchanged", async ($, on) => {
    const { w, ping } = await launched($, on, { agents: [row('helper-a'), row('helper-b', { status: 'running', at: T0 + 200 * SECOND })] })
    await w.clock.advance(2 * SECOND)
    await step($, ping, 0)
    await step($, ping, 1)
    const consumed = await report($, w, ping)
    expect(typeof consumed.consumed).toBe('string')
    expect(consumed.text).toBeUndefined()
    expect(w.reports.filter(one => one.agentId === ping), 'no notice of the ping reached the engine').toEqual([])
    const own = await report($, w, 'helper-b')
    expect(own.consumed).toBeUndefined()
    expect(own.text).toBe('ok')
    expect(w.reports).toEqual([{ agentId: 'helper-b', text: 'ok' }])
  })

  for (const status of ['failed', 'stopped'] as const) {
    test(`the ping's report is consumed when it ended ${status}`, async ($, on) => {
      const { w, ping } = await launched($, on, { agents: [row('helper-a')] })
      await w.clock.advance(2 * SECOND)
      const consumed = await report($, w, ping, status)
      expect(typeof consumed.consumed).toBe('string')
      expect(w.reports).toEqual([])
    })
  }
})

describe("the deadline (A ping's life, 6)", () => {
  test('a ping with no first step 60 s after its launch is stopped with TaskStop and its id', async ($, on) => {
    const { w, ping } = await launched($, on, { agents: [row('helper-a')] })
    const launchAt = w.spawns[0]?.at ?? 0
    // the tick before the deadline.
    await w.clock.set(launchAt + 55 * SECOND)
    expect(w.tools.filter(one => one.tool === 'TaskStop')).toEqual([])
    // the tick at the deadline or the one after it: the design does not say
    // whether a ping exactly 60 s old is past it.
    await w.clock.set(launchAt + 65 * SECOND)
    const stops = w.tools.filter(one => one.tool === 'TaskStop')
    expect(stops).toHaveLength(1)
    expect(stops[0]?.input.task_id).toBe(ping)
    expect(stops[0]?.agentId).toBeUndefined()
    // once.
    await w.clock.set(launchAt + 90 * SECOND)
    expect(w.tools.filter(one => one.tool === 'TaskStop')).toHaveLength(1)
  })
})

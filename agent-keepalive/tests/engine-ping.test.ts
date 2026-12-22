// what goes on while a ping runs: docs/design.md, "The log" (the hook on
// tool.call only watches) and "A ping's life" (5. The deadline).
import { describe, expect, test } from 'claude-code/testing'
import { LONG, PLUGIN, answer, at, logLines, row, session, toolCall } from './engine-harness'

describe('a tool call (The log)', () => {
  const BASH = { tool: 'Bash', command: 'make test', timeout: 600_000, run_in_background: true }
  for (const [name, agentId] of [
    ['a helper whose ping runs', 'helper-a'],
    ['an agent that no list shows', 'unlisted'],
    ["an agent whose row names the plugin as its spawner", 'spawned'],
    ['no agent', undefined],
  ] as const) {
    test(`a tool call of ${name} passes unchanged, and its result too`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a'), row('spawned', { status: 'running', at: null, spawnedBy: PLUGIN })] })
      answer(w, 'helper-a', 'held')
      await at(w, 274_999)
      expect(w.calls).toHaveLength(1)
      const result = await toolCall($, agentId, BASH)
      expect(w.tools).toHaveLength(1)
      // the kit can add keys of its own.
      expect(w.tools[0]).toMatchObject({ tool: 'Bash', agentId, input: agentId === undefined ? BASH : { ...BASH, agentId } })
      expect(result).toEqual({ result: 'ok-from-beneath' })
    })
  }
})

describe("the deadline (A ping's life, 5)", () => {
  test('a ping with no result 60 s after its launch is logged once, with reason deadline', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    const pings = () => logLines(w).filter(one => one.event === 'ping').map(one => [one.at, one.ping, one.outcome, one.reason])
    // the tick before the deadline.
    await at(w, 325_000)
    expect(pings()).toEqual([])
    await at(w, 330_000)
    expect(pings()).toEqual([[1_330_000, 'helper-a@1270000', 'failed', 'deadline']])
    await at(w, 360_000)
    expect(pings()).toHaveLength(1)
    expect(w.tools).toEqual([])
  })
})

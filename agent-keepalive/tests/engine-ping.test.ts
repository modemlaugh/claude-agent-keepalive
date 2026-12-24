// what goes on while a ping runs: docs/design.md, "The log" (the hook on
// tool.call only watches) and "A ping's life" (5. The deadline).
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { LONG, PLUGIN, SECOND, answer, at, logLines, row, session, toolCall } from './engine-harness'
import type { World } from './engine-harness'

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

// a tool call of `agentId` that the engine holds; returns what lets it end.
async function running($: Engine, w: World, agentId: string, input: Record<string, unknown>) {
  let open = () => {}
  w.gates.set(agentId, new Promise<void>(resolve => (open = resolve)))
  const done = toolCall($, agentId, input)
  await w.clock.settle()
  return async () => {
    open()
    await done
  }
}

const pending = (w: World) =>
  logLines(w)
    .filter(one => one.event === 'ping')
    .map(one => [one.helper, one.pendingTool, one.pendingTimeoutMs, one.pendingBackground])

describe('the tool call that a ping line names (The log)', () => {
  test('the newest one that still runs, and none that ended', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    const endBash = await running($, w, 'helper-a', { tool: 'Bash', command: 'make test', timeout: 600_000 })
    const endRead = await running($, w, 'helper-a', { tool: 'Read', file_path: '/projects/demo/a' })
    // the newer call ends first: the older one still runs.
    await endRead()
    await at(w, 275 * SECOND)
    await endBash()
    await at(w, 545 * SECOND)
    expect(pending(w)).toEqual([
      ['helper-a', 'Bash', 600_000, undefined],
      ['helper-a', undefined, undefined, undefined],
    ])
  })

  test('a time limit and a background flag of Bash alone, and only a number and a yes or no', async ($, on) => {
    const helpers = ['helper-a', 'helper-b', 'helper-c']
    const w = await session($, on, { helpersAfterFirstTick: true, agents: helpers.map(id => row(id)) })
    const ends = [
      // text in their place is a part of the tool's input, which no line holds.
      await running($, w, 'helper-a', { tool: 'Bash', command: 'ls', timeout: 'ten minutes', run_in_background: 'make test' }),
      await running($, w, 'helper-b', { tool: 'Agent', prompt: 'look', timeout: 600_000, run_in_background: true }),
      await running($, w, 'helper-c', { tool: 'Bash', command: 'ls', timeout: 600_000, run_in_background: false }),
    ]
    await at(w, 275 * SECOND)
    expect(pending(w)).toEqual([
      ['helper-a', 'Bash', undefined, undefined],
      ['helper-b', 'Agent', undefined, undefined],
      ['helper-c', 'Bash', 600_000, false],
    ])
    for (const end of ends) await end()
  })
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

for (const input of [
  { tool: 'Bash', command: 'ls' },
  { tool: 'Bash', command: 'ls', timeout: 12345, run_in_background: false, description: 'list files' },
  { tool: 'Bash', command: 'ls', timeout: 600000, run_in_background: true },
  { tool: 'Read', file_path: '/project/example' },
]) {
  test(`whole tool call and result pass through: ${JSON.stringify(input)}`, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a'), row('spawned', { spawnedBy: PLUGIN })] })
    for (const reply of [
      { result: 'ok-from-beneath' },
      { result: { stdout: 'output', stderr: '', interrupted: false }, text: 'output', ref: 17, context: ['context'], isReadOnly: true },
      { result: 'failed', isError: true, text: 'failed', ref: 18 },
      { deny: 'denied' },
    ]) {
      w.toolResult = reply
      const baseline = await toolCall($, undefined, { ...input, tool_use_id: 'toolu_example' })
      const beneath = { ...w.tools[w.tools.length - 1]!.input }
      expect(baseline).toEqual(reply)
      for (const agentId of ['helper-a', 'unlisted', 'spawned']) {
        const result = await toolCall($, agentId, { ...input, tool_use_id: 'toolu_example' })
        expect(w.tools[w.tools.length - 1]!.input).toEqual({ ...beneath, agentId })
        expect(result).toEqual(baseline)
      }
    }
  })
}

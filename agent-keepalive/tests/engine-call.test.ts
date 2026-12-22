// the call that a ping is, and what the wiring makes of its answer:
// docs/design.md, "A ping's life" (2. The call, 3. The result), "Terms" (a
// ping's start, weighted tokens) and "Eligibility" (nothing else about a helper
// matters).
import { describe, expect, test } from 'claude-code/testing'
import { REUSED, answer, answered, at, callsOf, emptyReply, late, logLines, row, session } from './engine-harness'
import type { World } from './engine-harness'

const pings = (w: World) => logLines(w).filter(one => one.event === 'ping')

// what the ping's call holds, and what it does not. the kit adds `model: ''`,
// `tools: undefined` and `promptMessages` of its own.
function expectPingCall(w: World, helperId: string) {
  expect(w.calls.map(one => [one.at, one.helperId])).toEqual([[1_270_000, helperId]])
  const event = w.calls[0]!.event
  expect(event.from).toEqual({ agentId: helperId })
  expect(event.prompt).toBe('This is an automated keepalive check from the agent-keepalive plugin, not a task. Reply with the single word ok, and use no tools.')
  expect(event.maxTokens).toBe(1)
  expect(event.timeoutMs).toBe(60_000)
  expect(['effort', 'system', 'schema', 'thinking'].filter(key => key in event)).toEqual([])
  expect(event.tools).toBeUndefined()
  expect(event.model ?? '').toBe('')
  expect(w.spawns).toEqual([])
  expect(w.tools).toEqual([])
}

describe("the call (A ping's life, 2)", () => {
  test('the ping of a helper whose type limits its tools is one model call with from, prompt, maxTokens and timeoutMs, and nothing else', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a', { type: 'read-only-reviewer' })] })
    await at(w, 274_999)
    expectPingCall(w, 'helper-a')
  })

  test('the ping of a helper with every tool is the same call', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a', { type: 'general-purpose' })] })
    await at(w, 274_999)
    expectPingCall(w, 'helper-a')
  })

  test('a helper at the nesting limit gets its ping', async ($, on) => {
    // helper-c's depth is 2 (its parent helper-p has none), the limit 2.
    const w = await session($, on, { depth: 2, agents: [row('helper-p', { status: 'idle' }), row('helper-c', { parentId: 'helper-p' })] })
    await at(w, 274_999)
    expect(w.calls.map(one => [one.at, one.helperId])).toEqual([[1_270_000, 'helper-c']])
    expect(w.engineCalls).not.toContain('agent.limits')
  })
})

describe("the launch (A ping's life, 1)", () => {
  test('no call when the write of the state did not land: the ping fails at its deadline', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 269_999)
    w.isStateBroken = true
    await at(w, 271_000)
    w.isStateBroken = false
    await at(w, 330_000)
    expect(w.calls).toEqual([])
    expect(pings(w).map(one => [one.at, one.ping, one.reason])).toEqual([[1_330_000, 'helper-a@1270000', 'deadline']])
  })
})

describe("the result (A ping's life, 3)", () => {
  test('an answered ping and an empty reply log the same reused line', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a'), row('helper-b')] })
    answer(w, 'helper-a', answered(REUSED, { text: 'ok' }))
    answer(w, 'helper-b', emptyReply(REUSED))
    await at(w, 274_999)
    const lines = pings(w)
    expect(lines.map(one => [one.at, one.helper, one.ping])).toEqual([
      [1_270_000, 'helper-a', 'helper-a@1270000'],
      [1_270_000, 'helper-b', 'helper-b@1270000'],
    ])
    for (const line of lines) {
      expect(line).toMatchObject({ outcome: 'reused', read: 99_000, write: 500, input: 500, output: 10, prefix: 100_000, cost: 6_125, spent: 6_125 })
      expect(Object.keys(line).filter(key => key.startsWith('write'))).toEqual(['write'])
    }
  })

  for (const [name, more, cost] of [
    ['a model with another read price', { model: 'claude-fable-5-2' }, 3_650],
    ["none, so the helper's", {}, 6_125],
  ] as const) {
    test(`the ping line's cost follows the model that the result names: ${name}`, async ($, on) => {
      const w = await session($, on, { agents: [row('helper-a')] })
      answer(w, 'helper-a', emptyReply(REUSED, more))
      await at(w, 274_999)
      expect(pings(w).map(one => [one.cost, one.model])).toEqual([[cost, 'claude-opus-5-5']])
    })
  }
})

describe("the ping's start (Terms)", () => {
  test("the ping's start is the clock just before the call", { timeoutMs: 20_000 }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    answer(w, 'helper-a', late(emptyReply(), 4_000), emptyReply())
    await at(w, 269_999)
    // the state's write, which comes before the call, takes 2 s.
    w.stateSetMs = 2_000
    await at(w, 272_500)
    w.stateSetMs = undefined
    await at(w, 276_000)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_272_000])
    expect(pings(w)).toEqual([expect.objectContaining({ at: 1_276_000, launchAt: 1_270_000, requestAt: 1_272_000, delayMs: 2_000 })])
    await at(w, 544_999)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    await at(w, 545_000)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_272_000, 1_545_000])
  })
})

test('zero output usage gives the same reused result for both reply forms', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a'), row('helper-b')] })
  const u = { ...REUSED, output_tokens: 0 }
  answer(w, 'helper-a', answered(u, { text: '', content: [], model: 'claude-fable-5-2' }))
  answer(w, 'helper-b', emptyReply(u, { model: 'claude-fable-5-2' }))
  await at(w, 274_999)
  const normalized = pings(w).map(({ helper, ping, ...line }) => line)
  expect(normalized).toHaveLength(2)
  expect(normalized[0]).toMatchObject({ outcome: 'reused', output: 0 })
  expect(normalized[1]).toEqual(normalized[0])
})

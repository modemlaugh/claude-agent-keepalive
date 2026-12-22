// the Claude Code versions the plugin runs on: docs/design.md, "The Claude Code
// version" and "Edge cases" ("The version").
import { describe, expect, test } from 'claude-code/testing'
import { at, endSession, row, session, startAgain, statusLine, toolCall } from './engine-harness'

const NEEDED = '2.1.339'

describe('a version that is new enough', () => {
  for (const version of ['2.1.339', '2.1.354', '2.1.340-dev']) {
    test(`on Claude Code ${version} the plugin pings, and shows no toast`, async ($, on) => {
      const w = await session($, on, { version: { version, base: version }, agents: [row('helper-a')] })
      expect(w.engineCalls[0]).toBe('session.version')
      expect(w.timers).toEqual([{ event: 'clock.every', ms: 5_000 }])
      await at(w, 274_999)
      expect(w.calls.map(one => [one.helperId, one.at])).toEqual([['helper-a', 1_270_000]])
      expect(w.toasts).toEqual([])
    })
  }

  test('a version that is new enough is not read again by a second session start', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await startAgain($)
    expect(w.engineCalls.filter(one => one === 'session.version')).toHaveLength(1)
    await at(w, 274_999)
    expect(w.calls.map(one => one.at)).toEqual([1_270_000])
  })
})

describe('a version that is too old, or cannot be read', () => {
  for (const [name, version] of [
    ['2.1.338', { version: '2.1.338', base: '2.1.338' }],
    ['a version that is no release', { version: 'nightly' }],
    ['an answer without a version', {}],
    ['a read that fails', 'throws'],
  ] as const) {
    test(`on ${name} the plugin does nothing, with one toast that names 2.1.339`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await session($, on, { version, agents: [row('helper-a')] })
      await at(w, 600_000)
      expect(await statusLine($, w, 'base')).toBe('base')
      expect(w.engineCalls).toEqual(['session.version', 'ui.toast'])
      expect(w.timers).toEqual([])
      expect(w.toasts).toEqual([expect.stringContaining(NEEDED)])
      expect([w.files.size, w.state.size, w.store.size]).toEqual([0, 0, 0])
    })
  }

  test('on a version that is too old, a second session start shows no second toast, and every hook passes on', async ($, on) => {
    const w = await session($, on, { version: { version: '2.1.338', base: '2.1.338' }, agents: [row('helper-a')] })
    expect(await startAgain($)).toEqual({ cwd: '/projects/demo' })
    expect(w.toasts).toHaveLength(1)
    const input = { tool: 'Bash', command: 'make test', timeout: 600_000 }
    const result = await toolCall($, 'helper-a', input)
    expect(w.tools).toEqual([{ tool: 'Bash', agentId: 'helper-a', input: expect.objectContaining(input) }])
    expect(result).toEqual(expect.objectContaining({ result: 'ok-from-beneath' }))
    expect(await endSession($, w, 'clear', 'session-2')).toEqual({ sessionId: 'session-1' })
    expect(w.toasts).toHaveLength(1)
    expect(w.engineCalls).toEqual(['session.version', 'ui.toast', 'session.version'])
  })
})

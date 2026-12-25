// when the plugin asks for a new drawing of the status line: docs/design.md,
// "The status line". The engine keeps a drawing until its props change or a
// plugin asks, so without that the mark waits for the next turn.
import { describe, expect, test } from 'claude-code/testing'
import { HALF, LONG, SECOND, T0, acrossReload, answer, at, callsOf, emptyReply, logLines, release, row, session, statusLine, thrown } from './engine-harness'
import type { World } from './engine-harness'

// the times of the plugin's asks, in seconds after the start.
const asked = (w: World) => w.redraws.map(one => (one.at - T0) / SECOND)

function agentOf(w: World, id: string) {
  const found = w.agents.find(one => one.id === id)
  if (found === undefined) throw new Error(`no ${id}`)
  return found
}

describe('a new drawing of the status line', () => {
  test('is asked for when a ping makes a helper warm, with no other event, and once', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    expect(await statusLine($, w, 'base')).toBe('base')
    await at(w, 270 * SECOND - 1)
    expect(asked(w), 'nothing is warm yet').toEqual([])
    await at(w, 272 * SECOND)
    expect(w.redraws).toEqual([{ event: 'ui.render', at: T0 + 270 * SECOND }])
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    // the ticks up to the next ping, and that ping, change no count.
    await at(w, 545 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(2)
    expect(asked(w)).toEqual([270])
  })

  test('is asked for once a change, also when nothing draws the status line', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 535 * SECOND)
    expect(asked(w)).toEqual([270])
  })

  test('comes with the result of a ping, not with the next tick', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272 * SECOND)
    expect(asked(w)).toEqual([])
    await release(w, 'helper-a')
    expect(asked(w)).toEqual([272])
  })

  test('is asked for each time the count changes', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a'), row('helper-b', { at: T0 + 20 * SECOND })] })
    await at(w, 288 * SECOND)
    expect(asked(w)).toEqual([270])
    await at(w, 292 * SECOND)
    expect(asked(w)).toEqual([270, 290])
    expect(await statusLine($, w, 'base')).toBe('base ♨️2')
  })

  for (const status of ['idle', 'completed'] as const) {
    test(`is asked for at the tick that finds the last warm helper ${status}: the mark goes`, async ($, on) => {
      const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
      await at(w, 281 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base ♨️1')
      agentOf(w, 'helper-a').status = status
      await at(w, 285 * SECOND)
      expect(asked(w)).toEqual([270, 285])
      expect(await statusLine($, w, 'base')).toBe('base')
      await at(w, 400 * SECOND)
      expect(asked(w)).toEqual([270, 285])
    })
  }

  test("is asked for when a warm helper's time runs out: the mark goes", { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    // the second ping, at 540 s, gets no answer.
    answer(w, 'helper-a', emptyReply(), 'held')
    await at(w, 569 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    expect(asked(w)).toEqual([270])
    await at(w, 570 * SECOND)
    expect(asked(w)).toEqual([270, 570])
    expect(await statusLine($, w, 'base')).toBe('base')
  })

  test('is asked for again when the last drawing shows another count than the one that stands', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 272 * SECOND)
    expect(asked(w)).toEqual([270])
    // a drawing on a clock that is far ahead for a moment shows no mark.
    w.clockShift = 400 * SECOND
    expect(await statusLine($, w, 'base')).toBe('base')
    w.clockShift = 0
    await at(w, 275 * SECOND)
    expect(asked(w)).toEqual([270, 275])
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
  })

  test('is asked for again after a drawing without the time, which shows no mark', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 272 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    expect(asked(w)).toEqual([270])
    w.onClockNow = () => {
      throw new Error('no clock in the test')
    }
    expect(await statusLine($, w, 'base')).toBe('base')
    w.onClockNow = undefined
    await at(w, 275 * SECOND)
    expect(asked(w)).toEqual([270, 275])
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    await at(w, 285 * SECOND)
    expect(asked(w), 'once').toEqual([270, 275])
  })

  test('is not asked for by a refused ping, nor by one that read half', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a'), row('helper-b')] })
    answer(w, 'helper-a', thrown())
    answer(w, 'helper-b', emptyReply(HALF))
    await at(w, 400 * SECOND)
    expect(callsOf(w, 'helper-a').length).toBeGreaterThan(0)
    expect(callsOf(w, 'helper-b').length).toBeGreaterThan(0)
    expect(asked(w)).toEqual([])
  })

  test('that fails costs no ping and no log line', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    w.isRedrawBroken = true
    await at(w, 545 * SECOND)
    expect(w.engineCalls).toContain('ui.invalidate')
    expect(callsOf(w, 'helper-a')).toHaveLength(2)
    expect(logLines(w).filter(one => one.event === 'ping').map(one => one.outcome)).toEqual(['reused', 'reused'])
  })

  acrossReload(
    'is asked for at the first tick after a reload that finds a warm helper',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { kept, helpersAfterFirstTick: true, agents: [row('helper-a')] })
      await at(w, 281 * SECOND)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      expect(await statusLine($, w, 'base'), 'no tick has listed the helpers yet').toBe('base')
      await at(w, 286 * SECOND)
      expect(asked(w)).toEqual([286])
      expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    },
  )
})

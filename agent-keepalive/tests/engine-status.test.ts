// the status line: docs/design.md, "The status line". N is the number of
// eligible helpers whose current generation had a reused ping and whose
// base + 300 s is still ahead; with N above 0 the plugin appends ` ♨️N`.
import { describe, expect, test } from 'claude-code/testing'
import { HALF, LONG, SECOND, answer, at, callsOf, emptyReply, release, row, session, statusLine } from './engine-harness'

describe('the status line', () => {
  // the control: passes on a plugin that registers nothing.
  test('unchanged while no helper is warm', async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    expect(await statusLine($, w, 'base')).toBe('base')
    await at(w, 100 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base')
  })

  test('♨️1 after a ping that reused the prefix, for five minutes from its request; a ping that read half adds nothing', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a'), row('helper-b')] })
    // helper-a's second ping, at T0 + 540 s, gets no answer: nothing renews its
    // cache again.
    answer(w, 'helper-a', 'held')
    answer(w, 'helper-b', emptyReply(HALF))
    await at(w, 275 * SECOND - 1)
    expect(await statusLine($, w, 'base'), 'launched, not yet warm').toBe('base')
    // both pings started at T0 + 270 s.
    await release(w, 'helper-a')
    await at(w, 280 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    await at(w, 540 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(2)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    // five minutes from the start of the ping.
    await at(w, 570 * SECOND - 1)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    await at(w, 570 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base')
  })

  test('the mark alone where no status command gives a text', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 285 * SECOND)
    expect(await statusLine($, w, null)).toBe(' ♨️1')
  })

  test('nothing for a warm helper that has gone idle', async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 285 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    const helper = w.agents.find(one => one.id === 'helper-a')
    if (helper === undefined) throw new Error('no helper-a')
    helper.status = 'idle'
    await at(w, 295 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base')
  })
})

// a helper that comes back while its ping runs: docs/design.md, "Generations".
// its next request starts a new generation; the ping of the old one is
// superseded: it runs to its end and is logged, and changes nothing of the new
// generation.
import { describe, expect, test } from 'claude-code/testing'
import type { CoreState } from '../types'
import { LONG, REUSED, answer, at, callsOf, coreState, emptyReply, logLines, release, row, session } from './engine-harness'

describe('a helper that comes back while its ping runs', () => {
  test("a ping whose helper makes a new request while it runs changes nothing of the new generation; the next ping comes at the new generation's time", { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held', emptyReply(REUSED))
    await at(w, 272_000)
    w.agents[0] = row('helper-a', { status: 'running', at: 1_272_000 })
    await at(w, 278_000)
    await release(w, 'helper-a', emptyReply(REUSED))
    const helper = (coreState(w) as CoreState).helpers['helper-a']
    expect(helper).toMatchObject({ gen: 1_272_000, base: 1_272_000, spent: 0, pings: 0, warm: false })
    expect(helper?.prefix).toBeUndefined()
    const pings = logLines(w).filter(one => one.event === 'ping')
    expect(pings).toEqual([expect.objectContaining({ gen: 1_000_000, superseded: true, outcome: 'reused', cost: 6_125 })])
    expect(pings[0]?.spent).toBeUndefined()
    await at(w, 544_999)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    await at(w, 545_000)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_270_000, 1_545_000])
  })
})

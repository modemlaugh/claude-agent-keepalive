// the waits with a ping, from the launch to their `return` line, in the core.
// docs/design.md, "What the pings saved". made-up ids and round numbers only.
import { describe, expect, test } from 'claude-code/testing'
import { discardUnsent, endWaits, forgetSums, helperEnded, initialState, tick } from '../hooks/core'
import type { AgentStatus, AgentView, CoreState, LogRecord, Sums } from '../hooks/core'
import { DUE, MODEL, OTHER_MODEL, SESSION, T0, calibration, config, copy, fail, fresh, helper, launchOne, lines, measure, one, refuse, tickAt, usage } from './core-fixtures'

const cfg = config()
const ID = 'helper-a'

/** the sums the list shows while the helper waits, and after a return that read its cache */
const BASE: Sums = { read: 100_000, write: 40_000, input: 10 }
const plus = (s: Sums, read: number, write: number, input = 2): Sums => ({ read: s.read + read, write: s.write + write, input: s.input + input })
const WHOLE = plus(BASE, 39_855, 197)

/** reused: prefix 39943; at the read price 0.05 its cost is 2080.75 */
const PING = usage({ read: 39_855, write: 0, input: 88 })
const COST = 2_080.75

/** the request that waits: 39,893 of input, and in the list's `tokenCount` its answer too */
const ITSELF = [39_700, 191] as const
const TOKENS = 39_950

const L = T0 + DUE
/** the helper's next request starts here */
const N = T0 + 330_000

type Row = { sums?: Sums; status?: AgentStatus; tokenCount?: number; model?: string }
const row = (at: number, { sums, status, tokenCount = TOKENS, model }: Row = {}, id = ID): AgentView => ({
  ...helper(id, at, { status, model }),
  tokenCount,
  ...(sums === undefined ? {} : { sums }),
})
const waiting = row(T0, { sums: BASE })

/** a helper with one ping in flight */
function launched(agents: AgentView[] = [waiting], before = fresh()) {
  const first = tickAt(before, T0 + 5_000, agents)
  return launchOne(first.state, L, agents)
}
/** a helper whose one ping ran */
function pinged(agents: AgentView[] = [waiting], before = fresh()) {
  const a = launched(agents, before)
  return { ...measure(a.state, a.id, L + 1_000, PING), id: a.id }
}
const see = (state: CoreState, now: number, agents: AgentView[]) => tickAt(state, now, agents)
const returns = (logs: readonly LogRecord[]) => lines(logs, 'return')
/** the end of a run, at which the list gives this row of the helper */
const end = (state: CoreState, last: AgentView | undefined, at = N + 5_000) => helperEnded(state, { helperId: ID, row: last, at })
const waitsOf = (state: CoreState) => Object.values(state.waits ?? {})

describe('the `return` line', () => {
  test('is written at the next request, with what the cache did and what the pings cost', () => {
    const t = see(pinged().state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(returns(t.logs)).toEqual([
      {
        v: 1, at: N + 5_000, event: 'return', session: SESSION, helper: ID, gen: T0, model: MODEL, ttl: '5m',
        nextAt: N, pings: 1, spent: COST, prefix: 39_943, read: 39_855, write: 197, input: 2, kept: 'whole', keptTokens: 39_855,
      },
    ])
    expect(waitsOf(t.state)).toEqual([])
  })

  test('is not written for a wait without a ping, and such a wait is not kept', () => {
    const a = see(fresh(), T0 + 5_000, [waiting])
    const b = see(a.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect([returns(b.logs), b.state.waits]).toEqual([[], undefined])
  })

  test('comes only when the list has the return: its response can end after the tick that sees the request', () => {
    const a = see(pinged().state, N, [row(N, { sums: BASE })])
    expect(returns(a.logs)).toEqual([])
    const b = see(a.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(b.logs))).toEqual(expect.objectContaining({ nextAt: N, read: 39_855, kept: 'whole' }))
  })

  test('takes the sums of the last reading before the return', () => {
    // a reading while the helper waits can add to the sums: its own request's response ended
    const a = see(pinged([row(T0, { sums: { read: 0, write: 0, input: 0 } })]).state, L + 10_000, [waiting])
    const b = see(a.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(b.logs))).toEqual(expect.objectContaining({ read: 39_855, write: 197, input: 2 }))
  })

  test('says `lost` also when one growth holds two requests', () => {
    const lost = plus(plus(BASE, 9_000, 31_000), 40_000, 300)
    const t = see(pinged().state, N + 5_000, [row(N, { sums: lost })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ read: 49_000, write: 31_300, input: 4, kept: 'lost' }))
  })

  test('says `part` when the last ping read a part, and the return read that part', () => {
    const a = launched()
    const part = measure(a.state, a.id, L + 1_000, usage({ read: 20_000, write: 0, input: 20_000 }))
    const t = see(part.state, N + 5_000, [row(N, { sums: plus(BASE, 20_000, 20_200) })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ prefix: 40_000, kept: 'part', keptTokens: 20_000 }))
  })

  test('says no `part` for what an earlier ping read, once a later one wrote', () => {
    const a = launched()
    const first = measure(a.state, a.id, L + 1_000, usage({ read: 20_000, write: 0, input: 20_000 }))
    const l = L + 1_000 + DUE
    const b = launchOne(first.state, l, [waiting])
    const second = measure(b.state, b.id, l + 1_000, usage({ read: 9_000, write: 31_000, input: 88 }))
    // the return read no more than that second ping did: the cache was lost
    const t = see(second.state, l + 100_000, [row(l + 95_000, { sums: plus(BASE, 9_000, 31_100) })])
    const line = one(returns(t.logs))
    expect(line).toEqual(expect.objectContaining({ pings: 2, prefix: 40_088, read: 9_000, kept: 'lost' }))
    expect(line.keptTokens).toBeUndefined()
  })

  test('says `whole` when the return read the cache and added a large result', () => {
    const t = see(pinged().state, N + 5_000, [row(N, { sums: plus(BASE, 39_855, 15_000) })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ read: 39_855, write: 15_000, kept: 'whole', keptTokens: 39_855 }))
  })

  test('says `unknown`, with its counts, when they cannot tell whether the cache was kept', () => {
    const t = see(pinged().state, N + 5_000, [row(N, { sums: plus(plus(BASE, 39_855, 15_000), 54_855, 15_000) })])
    const line = one(returns(t.logs))
    expect(line).toEqual(expect.objectContaining({ read: 94_710, write: 30_000, input: 4, kept: 'unknown' }))
    expect(line.keptTokens).toBeUndefined()
  })

  test('says `unknown`, with no counts, when another request comes and the growth still has no return', () => {
    const a = see(pinged().state, N, [row(N, { sums: plus(BASE, 0, 50) })])
    const b = see(a.state, N + 5_000, [row(N + 3_000, { sums: plus(BASE, 0, 60) })])
    const line = one(returns(b.logs))
    expect(line).toEqual(expect.objectContaining({ nextAt: N, pings: 1, spent: COST, prefix: 39_943, kept: 'unknown' }))
    expect([line.read, line.write, line.input]).toEqual([undefined, undefined, undefined])
  })

  test('says `unknown` at once when the list gives no sums', () => {
    const t = see(pinged([row(T0)]).state, N + 5_000, [row(N)])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
    expect(waitsOf(t.state)).toEqual([])
  })

  test('is written while the pings are off', () => {
    const t = see({ ...pinged().state, pingsOff: true }, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(t.logs)).kept).toBe('whole')
  })

  test('is written once for each wait, each with its own counts', () => {
    const a = see(pinged().state, N + 5_000, [row(N, { sums: WHOLE })])
    const l = N + DUE
    const b = launchOne(a.state, l, [row(N, { sums: WHOLE })])
    const c = measure(b.state, b.id, l + 1_000, PING)
    const d = see(c.state, l + 60_000, [row(l + 55_000, { sums: plus(WHOLE, 9_000, 31_000) })])
    expect(one(returns(d.logs))).toEqual(expect.objectContaining({ gen: N, pings: 1, spent: COST, read: 9_000, kept: 'lost' }))
    expect(returns(see(d.state, l + 65_000, [row(l + 55_000, { sums: plus(WHOLE, 9_000, 31_000) })]).logs)).toEqual([])
  })
})

describe('the waiting request is not its own return', () => {
  // its response ended only after the last reading that still had its time, so the sums lacked it
  const SELF = plus(BASE, ...ITSELF)

  test('the end of a helper whose last answer was long: `none`, with no time and no counts', () => {
    const line = one(returns(end(pinged().state, row(T0, { sums: SELF })).logs))
    expect(line).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'none' }))
    expect([line.nextAt, line.read, line.write, line.input, line.keptTokens]).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  test('the same when a ping was in flight at the end', () => {
    const a = launched()
    const e = end(a.state, row(T0, { sums: SELF }), L + 2_000)
    const t = see(measure(e.state, a.id, L + 1_000, PING).state, L + 10_000, [])
    const line = one(returns(t.logs))
    expect([line.kept, line.pings, line.nextAt]).toEqual(['none', 1, undefined])
  })

  test('a newer request in the list whose counts never came: `unknown`', () => {
    expect(one(returns(end(pinged().state, row(N, { sums: SELF })).logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
    const seen = see(pinged().state, N, [row(N, { sums: BASE })])
    expect(one(returns(end(seen.state, row(N, { sums: SELF })).logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
  })

  test('a growth that is larger is not that request alone', () => {
    const kept = (at: number, tokens: number) => one(returns(end(pinged().state, row(at, { sums: plus(BASE, 39_700, tokens - 39_702) })).logs)).kept
    expect([kept(T0, TOKENS), kept(N, TOKENS), kept(N, TOKENS + 1)]).toEqual(['none', 'unknown', 'whole'])
  })

  test('the list names that request at the end, and its sums say that another one came: `unknown`, never kept or lost', () => {
    for (const sums of [WHOLE, plus(BASE, 9_000, 31_000), plus(SELF, 39_890, 200), plus(BASE, 0, 50), plus(BASE, -1, 0, 0)]) {
      const line = one(returns(end(pinged().state, row(T0, { sums })).logs))
      expect(line).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'unknown' }))
      expect([line.nextAt, line.read, line.keptTokens]).toEqual([undefined, undefined, undefined])
    }
  })

  // from here the growth begins with the waiting request, or it is a smaller return: what both read was kept
  const both = { read: 79_590, write: 391, input: 4 }

  test('a tick that sees the next request, and only the waiting one in the sums: the line waits for the return’s counts', () => {
    const a = see(pinged().state, N, [row(N, { sums: SELF })])
    expect(returns(a.logs)).toEqual([])
    const b = see(copy(a.state), N + 5_000, [row(N, { sums: SELF })])
    expect(returns(b.logs)).toEqual([])
    const c = see(b.state, N + 10_000, [row(N, { sums: plus(SELF, 39_890, 200) })])
    expect(one(returns(c.logs))).toEqual(expect.objectContaining({ nextAt: N, ...both, kept: 'whole', keptTokens: 39_597 }))
  })

  test('the same, and the helper ends before a tick has the return', () => {
    const a = see(pinged().state, N, [row(N, { sums: SELF })])
    expect(one(returns(end(a.state, row(N, { sums: plus(SELF, 39_890, 200) })).logs))).toEqual(expect.objectContaining({ nextAt: N, ...both, kept: 'whole' }))
  })

  test('a part that was not read can be the waiting request’s or the return’s: `unknown`, not `lost`', () => {
    const wrote = plus(BASE, 20_000, 19_891)
    for (const [first, then] of [[wrote, plus(wrote, 39_890, 200)], [SELF, plus(SELF, 9_000, 31_100)]] as const) {
      const a = see(pinged().state, N, [row(N, { sums: first })])
      const line = one(returns(see(a.state, N + 5_000, [row(N, { sums: then })]).logs))
      expect([line.kept, line.keptTokens, line.read]).toEqual(['unknown', undefined, then.read - BASE.read])
      expect(one(returns(end(a.state, row(N, { sums: then })).logs)).kept).toBe('unknown')
    }
  })

  test('both in one growth, after a ping that read a part: what the waiting request read is not taken for a kept part', () => {
    const half = usage({ read: 20_000, write: 0, input: 19_943 })
    const a = launched()
    const c = measure(a.state, a.id, L + 1_000, half)
    // the waiting request read 20,000 and wrote the rest. the return read 9,000: the cache was lost
    const line = one(returns(see(c.state, N + 5_000, [row(N, { sums: plus(plus(BASE, 20_000, 19_891), 9_000, 31_100) })]).logs))
    expect([line.kept, line.keptTokens, line.read]).toEqual(['unknown', undefined, 29_000])
  })

  test('it alone is there when a further request begins: `unknown`', () => {
    const a = see(pinged().state, N, [row(N, { sums: SELF })])
    expect(one(returns(see(a.state, N + 5_000, [row(N + 3_000, { sums: SELF })]).logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
  })

  test('with no `tokenCount` the two cannot be told apart: `unknown`', () => {
    const bare = { ...waiting, tokenCount: undefined }
    expect(one(returns(end(pinged([bare]).state, row(N, { sums: WHOLE })).logs)).kept).toBe('unknown')
    const t = see(pinged([bare]).state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(t.logs)).kept).toBe('unknown')
  })

  test('after the end of its run the waiting request is in the sums, so a smaller next one is the return', () => {
    // a new run can leave out what the former one thought: its prompt is smaller than `tokenCount`
    const parked = [row(T0, { sums: BASE, status: 'waiting', tokenCount: 45_000 })]
    const a = end(see(fresh(), T0 + 5_000, parked).state, parked[0], T0 + 6_000)
    const b = launchOne(a.state, L, parked)
    const c = measure(b.state, b.id, L + 1_000, PING)
    const t = see(see(c.state, L + 5_000, parked).state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ kept: 'whole', keptTokens: 39_855 }))
    expect(one(returns(end(c.state, row(N, { sums: WHOLE })).logs))).toEqual(expect.objectContaining({ kept: 'whole', keptTokens: 39_855 }))
  })
})

describe('a helper whose model changes', () => {
  test('at the return: `unknown` at once, for its sums are another model’s, and so is the cache', () => {
    // these would pass for a return that read its cache, were they the same model's
    const t = see(pinged().state, N + 5_000, [row(N, { sums: WHOLE, model: OTHER_MODEL })])
    const line = one(returns(t.logs))
    expect(line).toEqual(expect.objectContaining({ model: MODEL, nextAt: N, kept: 'unknown' }))
    expect([line.read, line.keptTokens]).toEqual([undefined, undefined])
  })

  test('at the request after the return: the return was not measured, and the later sums do not count', () => {
    const a = see(pinged().state, N, [row(N, { sums: BASE })])
    expect(returns(a.logs)).toEqual([])
    const b = see(a.state, N + 5_000, [row(N + 3_000, { sums: WHOLE, model: OTHER_MODEL })])
    expect(one(returns(b.logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
  })

  test('at its last request, which only the end shows: `unknown`', () => {
    const line = one(returns(end(pinged().state, row(N, { sums: WHOLE, model: OTHER_MODEL })).logs))
    expect([line.kept, line.nextAt, line.read]).toEqual(['unknown', N, undefined])
  })
})

describe('a wait with two lines', () => {
  test('its run ended, the helper stayed listed and was pinged on: each line has its own pings', () => {
    const first = end(pinged().state, waiting, L + 5_000)
    expect(one(returns(first.logs))).toEqual(expect.objectContaining({ gen: T0, pings: 1, spent: COST, kept: 'none' }))
    const l = L + 1_000 + DUE
    const b = launchOne(first.state, l, [waiting])
    const c = measure(b.state, b.id, l + 1_000, PING)
    const e = end(c.state, row(l + 55_000, { sums: WHOLE }), l + 60_000)
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ gen: T0, pings: 1, spent: COST, kept: 'whole' }))
  })
})

describe('a session that ends for good', () => {
  const AT = L + 20_000

  test('each wait that is still on gets its line, `unknown`, with the cost of its pings', () => {
    const both = [waiting, row(T0, { sums: BASE }, 'helper-b')]
    const t = tickAt(tickAt(fresh(), T0 + 5_000, both).state, L, both)
    const ran = t.launches.reduce((state, { id }) => measure(state, id, L + 1_000, PING).state, t.state)
    const e = endWaits(ran, AT)
    const line = { v: 1, at: AT, event: 'return', session: SESSION, gen: T0, model: MODEL, ttl: '5m', pings: 1, spent: COST, prefix: 39_943, kept: 'unknown' }
    expect(e.logs).toEqual([{ ...line, helper: ID }, { ...line, helper: 'helper-b' }] as LogRecord[])
    expect(waitsOf(e.state)).toEqual([])
  })

  test('a wait with no ping that ran gets none', () => {
    const e = endWaits(launched().state, AT)
    expect([e.logs, waitsOf(e.state)]).toEqual([[], []])
  })

  test('a ping in flight does not hold the line, and its cost is not in it', () => {
    const l = L + 1_000 + DUE
    const b = launchOne(pinged().state, l, [waiting])
    expect(one(returns(endWaits(b.state, l + 1_000).logs))).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'unknown' }))
  })

  test('a return whose line waits for a ping is `unknown` too: the ping’s cost is not known', () => {
    const l = L + 1_000 + DUE
    const b = launchOne(pinged().state, l, [waiting])
    const c = see(b.state, l + 5_000, [row(l + 2_000, { sums: WHOLE })])
    expect(returns(c.logs)).toEqual([])
    const line = one(returns(endWaits(c.state, l + 6_000).logs))
    expect([line.kept, line.read, line.keptTokens]).toEqual(['unknown', undefined, undefined])
  })

  test('a state with no wait gives no line, and stays as it is', () => {
    const e = endWaits(fresh(), AT)
    expect([e.logs, e.state]).toEqual([[], fresh()])
  })
})

describe('pings that did not run, and pings still in flight', () => {
  test('a refused ping alone gives no line', () => {
    const a = launched()
    const r = refuse(a.state, a.id, L + 100)
    const t = see(r.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect([returns(t.logs), waitsOf(t.state)]).toEqual([[], []])
  })

  test('a failed ping alone gives no line', () => {
    const a = launched()
    const f = fail(a.state, a.id, L + 100)
    const t = see(f.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect([returns(t.logs), waitsOf(t.state)]).toEqual([[], []])
  })

  test('a ping past its deadline gives no line', () => {
    const t = see(launched().state, N + 5_000, [row(N, { sums: WHOLE })])
    expect([lines(t.logs, 'ping').length, returns(t.logs), waitsOf(t.state)]).toEqual([1, [], []])
  })

  test('a ping closed by a reload gives no line', () => {
    const t = tickAt(launched().state, L + 5_000, [row(L + 2_000, { sums: WHOLE })], cfg, true)
    expect([returns(t.logs), waitsOf(t.state)]).toEqual([[], []])
  })

  test('a ping that was never sent gives no line', () => {
    const a = launched()
    const t = see(discardUnsent(a.state, a.id), N + 5_000, [row(N, { sums: WHOLE })])
    expect([returns(t.logs), waitsOf(t.state)]).toEqual([[], []])
  })

  test('the line waits for a ping still in flight, and counts it when it ran', () => {
    const next = [row(L + 2_000, { sums: WHOLE })]
    const a = see(launched().state, L + 5_000, next)
    expect(returns(a.logs)).toEqual([])
    const id = `${ID}@${L}`
    const late = measure(a.state, id, L + 1_000, PING)
    expect(one(lines(late.logs, 'ping')).superseded).toBe(true)
    const b = see(late.state, L + 10_000, next)
    expect(one(returns(b.logs))).toEqual(expect.objectContaining({ gen: T0, pings: 1, spent: COST, kept: 'whole' }))
  })

  test('the line waits with the counts of the return: a later request adds nothing to them', () => {
    const l = L + 1_000 + DUE
    const b = launchOne(pinged().state, l, [waiting])
    const c = see(b.state, l + 5_000, [row(l + 2_000, { sums: WHOLE })])
    // the helper's next request but one starts while the second ping is still in flight
    const later = [row(l + 7_000, { sums: plus(WHOLE, 9_000, 31_000) })]
    const d = see(c.state, l + 10_000, later)
    const e = measure(d.state, b.id, l + 1_000, PING)
    const t = see(e.state, l + 15_000, later)
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ nextAt: l + 2_000, pings: 2, read: 39_855, write: 197, input: 2, kept: 'whole' }))
  })

  test('two pings of one wait count together, the last one gives the prefix and the part', () => {
    const a = launched()
    const first = measure(a.state, a.id, L + 1_000, PING)
    const l = L + 1_000 + DUE
    const agents = [waiting]
    const b = launchOne(first.state, l, agents)
    const second = measure(b.state, b.id, l + 1_000, usage({ read: 20_000, write: 0, input: 20_000 }))
    const t = see(second.state, l + 100_000, [row(l + 95_000, { sums: plus(BASE, 20_000, 20_200) })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ pings: 2, spent: COST + 21_000, prefix: 40_000, kept: 'part', keptTokens: 20_000 }))
  })
})

describe('the end of a helper', () => {
  test('with a last request that no tick saw: the list gives it', () => {
    const e = end(pinged().state, row(N, { sums: WHOLE }))
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ at: N + 5_000, nextAt: N, read: 39_855, write: 197, kept: 'whole' }))
    expect(waitsOf(e.state)).toEqual([])
  })

  test('with a return that a tick saw before the list had its counts: the time of the first request after the wait', () => {
    const a = see(pinged().state, N, [row(N, { sums: BASE })])
    const e = end(a.state, row(N + 3_000, { sums: plus(WHOLE, 40_052, 100) }))
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ nextAt: N, read: 79_907, kept: 'whole' }))
  })

  test('with no further request: `none`, with no time and no counts', () => {
    const line = one(returns(end(pinged().state, waiting).logs))
    expect(line).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'none' }))
    expect([line.nextAt, line.read, line.write, line.input]).toEqual([undefined, undefined, undefined, undefined])
  })

  test('of a later run of a helper that was woken: measured as any other, kept and lost', () => {
    const first = row(T0 - 60_000, { sums: { read: 0, write: 30_000, input: 5 } })
    const done = end(see(fresh(), T0 + 1_000, [first]).state, first, T0 + 2_000)
    // with its row all the time, or gone in between
    for (const between of [[first], []]) {
      const c = pinged([waiting], see(done.state, T0 + 3_000, between).state)
      expect(one(returns(end(c.state, row(N, { sums: WHOLE })).logs))).toEqual(expect.objectContaining({ kept: 'whole', keptTokens: 39_855 }))
      expect(one(returns(end(c.state, row(N, { sums: plus(BASE, 9_000, 31_000) })).logs)).kept).toBe('lost')
      expect(one(returns(end(c.state, waiting).logs)).kept).toBe('none')
    }
  })

  test('of the run after a wait between two runs: the same', () => {
    // the run ended with the request at T0, and the helper waits on background work it owns
    const old = row(T0, { sums: BASE, status: 'waiting' })
    const parked = end(see(fresh(), T0 + 5_000, [old]).state, old, T0 + 6_000)
    const b = launchOne(parked.state, L, [old])
    const c = measure(b.state, b.id, L + 1_000, PING)
    expect(one(returns(end(c.state, row(N, { sums: WHOLE })).logs))).toEqual(expect.objectContaining({ nextAt: N, read: 39_855, write: 197, input: 2, kept: 'whole' }))
  })

  test('of one helper: the wait of another goes on', () => {
    const both = [waiting, row(T0, { sums: BASE }, 'helper-b')]
    const t = tickAt(tickAt(fresh(), T0 + 5_000, both).state, L, both)
    const ran = t.launches.reduce((state, { id }) => measure(state, id, L + 1_000, PING).state, t.state)
    const e = end(ran, undefined, L + 5_000)
    expect(returns(e.logs).map(line => line.helper)).toEqual([ID])
    const next = see(e.state, N + 5_000, [row(N, { sums: WHOLE }, 'helper-b')])
    expect(returns(next.logs).map(line => [line.helper, line.kept])).toEqual([['helper-b', 'whole']])
  })

  test('of a run with two waits, each with a ping: the second one is measured too', () => {
    const a = see(pinged().state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(a.logs)).kept).toBe('whole')
    const b = launchOne(a.state, N + DUE, [row(N, { sums: WHOLE })])
    const c = measure(b.state, b.id, N + DUE + 1_000, PING)
    const last = N + DUE + 60_000
    for (const [read, write, kept] of [[40_052, 300, 'whole'], [9_000, 31_300, 'lost']] as const) {
      const e = end(c.state, row(last, { sums: plus(WHOLE, read, write) }), last + 5_000)
      expect(one(returns(e.logs))).toEqual(expect.objectContaining({ gen: N, nextAt: last, pings: 1, read, write, kept }))
    }
  })

  test('with no row, a row without a last request, or one without sums: `unknown`, with the cost of the pings', () => {
    for (const [last, nextAt] of [[undefined], [{ ...waiting, lastRequest: undefined }], [row(T0)], [row(N), N]] as const) {
      const e = end(pinged().state, last)
      const line = one(returns(e.logs))
      expect(line).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'unknown' }))
      expect([line.nextAt, line.read, line.keptTokens, waitsOf(e.state)]).toEqual([nextAt, undefined, undefined, []])
    }
  })

  /** a second ping is in flight when a tick sees these next requests. the line waits for it */
  const l = L + 1_000 + DUE
  const held = (...next: AgentView[]) => {
    const b = launchOne(pinged().state, l, [waiting])
    return next.reduce((state, seen, i) => see(state, l + 5_000 * (i + 1), [seen]).state, b.state)
  }
  /** the end of the run, and what the line says once that ping is settled */
  const settled = (state: CoreState, last: AgentView | undefined) => {
    const e = end(state, last, l + 12_000)
    expect(returns(e.logs)).toEqual([])
    return one(returns(see(measure(e.state, `${ID}@${l}`, l + 13_000, PING).state, l + 15_000, []).logs))
  }

  test('a return that a tick measured stays as it is, whatever the end shows', () => {
    const state = held(row(l + 2_000, { sums: WHOLE }))
    for (const last of [undefined, waiting, row(l + 11_000, { sums: plus(WHOLE, 9_000, 31_000) }), row(l + 11_000, { sums: BASE, model: OTHER_MODEL })]) {
      expect(settled(state, last)).toEqual(expect.objectContaining({ pings: 2, nextAt: l + 2_000, read: 39_855, write: 197, kept: 'whole' }))
    }
  })

  test('a wait that took its last reading without a return stays `unknown`', () => {
    const state = held(row(l + 2_000, { sums: BASE }), row(l + 7_000, { sums: BASE }))
    for (const last of [undefined, row(l + 7_000, { sums: WHOLE })]) {
      const line = settled(state, last)
      expect(line).toEqual(expect.objectContaining({ pings: 2, nextAt: l + 2_000, kept: 'unknown' }))
      expect([line.read, line.keptTokens]).toEqual([undefined, undefined])
    }
  })

  test('with a ping in flight: the line comes once the ping is settled', () => {
    const a = launched()
    const e = end(a.state, row(L + 1_500, { sums: WHOLE }), L + 2_000)
    expect(returns(e.logs)).toEqual([])
    const late = measure(e.state, a.id, L + 1_000, PING)
    const t = see(late.state, L + 10_000, [])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ pings: 1, spent: COST, nextAt: L + 1_500, kept: 'whole' }))
  })

  test('a list that still names the ended helper, with its old sums, takes nothing back', () => {
    const a = launched()
    const e = end(a.state, row(L + 1_500, { sums: WHOLE }), L + 2_000)
    const b = see(e.state, L + 5_000, [waiting])
    const late = measure(b.state, a.id, L + 1_000, PING)
    const t = see(late.state, L + 10_000, [])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ read: 39_855, kept: 'whole' }))
  })

  test('of a helper with no ping: no line, and no wait', () => {
    const a = see(fresh(), T0 + 5_000, [waiting])
    const e = end(a.state, waiting)
    expect([e.logs, waitsOf(e.state), { ...e.state.ended }]).toEqual([[], [], { [ID]: T0 }])
  })

  test('of one helper: the wait of another goes on', () => {
    const both = [waiting, row(T0, { sums: BASE }, 'helper-b')]
    const t = tickAt(tickAt(fresh(), T0 + 5_000, both).state, L, both)
    const ran = t.launches.reduce((state, { id }) => measure(state, id, L + 1_000, PING).state, t.state)
    const e = end(ran, undefined, L + 5_000)
    expect(returns(e.logs).map(line => line.helper)).toEqual([ID])
    const next = see(e.state, N + 5_000, [row(N, { sums: WHOLE }, 'helper-b')])
    expect(returns(next.logs).map(line => [line.helper, line.kept])).toEqual([['helper-b', 'whole']])
  })

  test('gone from the list with no end heard: `unknown`, at the second tick without it', () => {
    const a = see(pinged().state, N, [])
    expect(returns(a.logs)).toEqual([])
    const b = see(a.state, N + 5_000, [])
    const line = one(returns(b.logs))
    expect(line).toEqual(expect.objectContaining({ pings: 1, kept: 'unknown' }))
    expect(line.nextAt).toBeUndefined()
  })

  test('listed as ended with no end heard: the same', () => {
    const ended = [row(T0, { sums: BASE, status: 'completed' })]
    const b = see(see(pinged().state, N, ended).state, N + 5_000, ended)
    expect(one(returns(b.logs)).kept).toBe('unknown')
  })

  test('missing from one reading only: the wait goes on', () => {
    const a = see(pinged().state, L + 10_000, [])
    // past the latest time for a ping, so that none is in flight
    const b = see(a.state, L + 30_000, [waiting])
    const c = see(b.state, N + 5_000, [row(N, { sums: WHOLE })])
    const d = see(c.state, N + 10_000, [])
    expect([returns(b.logs).length, one(returns(c.logs)).kept, returns(d.logs)]).toEqual([0, 'whole', []])
  })

  test('missing from one reading, and later from one more: the wait goes on', () => {
    const a = see(pinged().state, L + 10_000, [])
    const b = see(a.state, L + 30_000, [waiting])
    const c = see(b.state, L + 40_000, [])
    const d = see(c.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect([returns(c.logs).length, one(returns(d.logs)).kept]).toEqual([0, 'whole'])
  })
})

// the list goes on naming a helper whose run ended. could its next prompt be smaller than the last one and its answer, a
// return that lost the cache would have the size of the waiting request
describe('a next request that is smaller', () => {
  const SMALL = plus(BASE, 9_000, 30_700)
  const NEXT = plus(SMALL, 39_700, 300)
  /** what the lines say when a small return comes, and then a quick request that reads what it wrote */
  const small = (state: CoreState) => {
    const a = see(state, N + 5_000, [row(N, { sums: SMALL })])
    const b = see(a.state, N + 10_000, [row(N + 7_000, { sums: NEXT })])
    return returns([...a.logs, ...b.logs]).map(l => [l.kept, l.keptTokens])
  }
  /** `agents` wait after the end of their run, with one ping since */
  const parked = (ended: CoreState, agents: AgentView[], at = T0) => {
    const b = launchOne(ended, at + DUE, agents)
    return measure(b.state, b.id, at + DUE + 1_000, PING).state
  }

  test('its run’s end was not heard: a lost cache is `unknown`, never `whole`', () => {
    expect(small(pinged().state)).toEqual([['unknown', undefined]])
  })

  test('its run’s end was heard: the next request is the return, so `lost`', () => {
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, waiting, T0 + 6_000)
    expect(small(parked(ended.state, [waiting]))).toEqual([['lost', undefined]])
  })

  test('the same when only the list at the end named that request', () => {
    const last = [row(T0 + 7_000, { sums: BASE })]
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, last[0], T0 + 8_000)
    expect(small(parked(see(ended.state, T0 + 10_000, last).state, last, T0 + 7_000))).toEqual([['lost', undefined]])
  })

  test('the list did not name that request at the end: `unknown`, also with an entry of an earlier run', () => {
    const last = [row(T0 + 7_000, { sums: BASE })]
    const before = see(fresh(), T0 + 5_000, [waiting]).state
    for (const earlier of [before, end(before, waiting, T0 + 6_000).state]) {
      const ended = end(earlier, undefined, T0 + 8_000).state
      expect(ended.ended).toEqual(earlier.ended)
      expect(small(parked(see(ended, T0 + 10_000, last).state, last, T0 + 7_000))).toEqual([['unknown', undefined]])
    }
  })

  test('a request of the next run is not one of the run that ended, also when the clock went back', () => {
    // the first run ended with the request at T0, and the next one's requests have earlier times
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, waiting, T0 + 6_000)
    const at = T0 - 20_000
    const next = [row(at, { sums: BASE })]
    const c = parked(see(ended.state, at + 5_000, next).state, next, at)
    // the answer to it ends after the last reading: the sums then have the waiting request itself
    expect(one(returns(end(c, row(at, { sums: plus(BASE, ...ITSELF) })).logs)).kept).toBe('none')
  })
})

describe('the state', () => {
  test('sums that started over, as after a /clear, are not measured', () => {
    const a = see(pinged().state, N, [row(N, { sums: BASE })])
    const b = see(forgetSums(a.state), N + 5_000, [row(N, { sums: WHOLE })])
    const c = see(b.state, N + 10_000, [row(N + 7_000, { sums: WHOLE })])
    expect(one(returns([...b.logs, ...c.logs])).kept).toBe('unknown')
  })

  test('a wait that is still on at a /clear takes its sums from the next reading', () => {
    const s = forgetSums(pinged().state)
    const a = see(s, L + 10_000, [waiting])
    const b = see(a.state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(b.logs)).kept).toBe('whole')
  })

  test('after a /clear the end of a helper is not measured, until a tick has read the sums again', () => {
    const s = forgetSums(pinged().state)
    for (const last of [waiting, row(N, { sums: WHOLE })]) expect(one(returns(end(s, last).logs)).kept).toBe('unknown')
    const a = see(s, L + 10_000, [waiting])
    expect(one(returns(end(a.state, row(N, { sums: WHOLE })).logs)).kept).toBe('whole')
  })

  test('a /clear changes nothing but the sums before each return', () => {
    const { state } = pinged()
    const expected = copy(state)
    for (const w of waitsOf(expected)) delete w.base
    expect(forgetSums(state)).toEqual(expected)
  })

  test('a state from an older version gives `unknown`, not an error', () => {
    const old = copy(pinged().state)
    delete old.waits
    const t = see(old, N + 5_000, [row(N, { sums: WHOLE })])
    expect(returns(t.logs)).toEqual([])
    expect(end(old, row(N, { sums: WHOLE })).logs).toEqual([])
  })

  test('the waits survive JSON and back, and no function changes its input', () => {
    const { state } = pinged()
    const before = copy(state)
    end(state, row(N, { sums: WHOLE }))
    forgetSums(state)
    endWaits(state, N)
    see(state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(state).toEqual(before)
    expect(see(copy(state), N + 5_000, [row(N, { sums: WHOLE })])).toEqual(see(state, N + 5_000, [row(N, { sums: WHOLE })]))
  })

  test('a helper with an id that names a property of an object', () => {
    const agents = [row(T0, { sums: BASE }, '__proto__')]
    const first = tick(initialState('s', calibration()), { now: T0 + 5_000, agents, config: cfg })
    const b = launchOne(first.state, L, agents)
    const c = measure(b.state, b.id, L + 1_000, PING)
    const e = helperEnded(c.state, { helperId: '__proto__', row: row(N, { sums: WHOLE }, '__proto__'), at: N })
    expect(one(returns(e.logs)).kept).toBe('whole')
  })
})

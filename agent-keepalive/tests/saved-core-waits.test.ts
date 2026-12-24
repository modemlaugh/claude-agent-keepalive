// the waits with a ping, from the launch to their `return` line, in the core.
// docs/design.md, "What the pings saved". made-up ids and round numbers only.
import { describe, expect, test } from 'claude-code/testing'
import { discardUnsent, endWaits, forgetEnds, forgetSums, helperEnded, initialState, tick } from '../hooks/core'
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

type Row = { sums?: Sums; status?: AgentStatus; startTime?: number; tokenCount?: number; model?: string }
const row = (at: number, { sums, status, startTime = T0, tokenCount = TOKENS, model }: Row = {}, id = ID): AgentView => ({
  ...helper(id, at, { status, model }),
  startTime,
  tokenCount,
  ...(sums === undefined ? {} : { sums }),
})
const waiting = row(T0, { sums: BASE })

/** a helper with one ping in flight */
function launched(agents: AgentView[] = [waiting]) {
  const first = tickAt(fresh(), T0 + 5_000, agents)
  return launchOne(first.state, L, agents)
}
/** a helper whose one ping ran */
function pinged(agents: AgentView[] = [waiting]) {
  const a = launched(agents)
  return { ...measure(a.state, a.id, L + 1_000, PING), id: a.id }
}
const see = (state: CoreState, now: number, agents: AgentView[]) => tickAt(state, now, agents)
const returns = (logs: readonly LogRecord[]) => lines(logs, 'return')
const end = (state: CoreState, sums: Sums | undefined, at = N + 5_000, listAt?: number, model: string | undefined = MODEL) =>
  helperEnded(state, { helperId: ID, sums, model, at, listAt, config: cfg })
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
    const line = one(returns(end(pinged().state, SELF).logs))
    expect(line).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'none' }))
    expect([line.nextAt, line.read, line.write, line.input, line.keptTokens]).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  test('the same when the list still names the helper, with that request', () => {
    expect(one(returns(end(pinged().state, SELF, N + 5_000, T0).logs)).kept).toBe('none')
  })

  test('the same when a ping was in flight at the end', () => {
    const a = launched()
    const e = end(a.state, SELF, L + 2_000)
    const t = see(measure(e.state, a.id, L + 1_000, PING).state, L + 10_000, [])
    const line = one(returns(t.logs))
    expect([line.kept, line.pings, line.nextAt]).toEqual(['none', 1, undefined])
  })

  test('a newer request in the list whose counts never came: `unknown`', () => {
    expect(one(returns(end(pinged().state, SELF, N + 5_000, N).logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
    const seen = see(pinged().state, N, [row(N, { sums: BASE })])
    expect(one(returns(end(seen.state, SELF).logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
  })

  test('a growth that is larger holds a further request', () => {
    const size = (tokens: number) => plus(BASE, 39_700, tokens - 39_702)
    expect(one(returns(end(pinged().state, size(TOKENS)).logs)).kept).toBe('none')
    expect(one(returns(end(pinged().state, size(TOKENS + 1)).logs)).kept).toBe('whole')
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
    expect(one(returns(end(a.state, plus(SELF, 39_890, 200)).logs))).toEqual(expect.objectContaining({ nextAt: N, ...both, kept: 'whole' }))
  })

  test('a part that was not read can be the waiting request’s or the return’s: `unknown`, not `lost`', () => {
    const wrote = plus(BASE, 20_000, 19_891)
    for (const [first, then] of [[wrote, plus(wrote, 39_890, 200)], [SELF, plus(SELF, 9_000, 31_100)]] as const) {
      const a = see(pinged().state, N, [row(N, { sums: first })])
      const line = one(returns(see(a.state, N + 5_000, [row(N, { sums: then })]).logs))
      expect([line.kept, line.keptTokens, line.read]).toEqual(['unknown', undefined, then.read - BASE.read])
      expect(one(returns(end(a.state, then).logs)).kept).toBe('unknown')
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
    expect(one(returns(end(pinged([bare]).state, WHOLE).logs)).kept).toBe('unknown')
    const t = see(pinged([bare]).state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(t.logs)).kept).toBe('unknown')
  })

  test('after the end of its run the waiting request is in the sums, so a smaller next one is the return', () => {
    // a new run can leave out what the former one thought: its prompt is smaller than `tokenCount`
    const parked = [row(T0, { sums: BASE, status: 'waiting', tokenCount: 45_000 })]
    const a = end(see(fresh(), T0 + 5_000, parked).state, BASE, T0 + 6_000)
    const b = launchOne(a.state, L, parked)
    const c = measure(b.state, b.id, L + 1_000, PING)
    const t = see(see(c.state, L + 5_000, parked).state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ kept: 'whole', keptTokens: 39_855 }))
    expect(one(returns(end(c.state, { read: 39_855, write: 197, input: 2 }).logs))).toEqual(expect.objectContaining({ kept: 'whole', keptTokens: 39_855 }))
  })
})

describe('a helper whose model changes', () => {
  const OTHERS = { ...BASE, hasOthers: true as const }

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

  test('at its last request, seen only in the run’s counts: `unknown`', () => {
    expect(one(returns(end(pinged().state, WHOLE, N + 5_000, N, OTHER_MODEL).logs)).kept).toBe('unknown')
    const e = helperEnded(pinged().state, { helperId: ID, sums: WHOLE, at: N + 5_000, config: cfg })
    expect(one(returns(e.logs)).kept).toBe('unknown')
  })

  test('before the wait: the returns that a tick sees are measured', () => {
    const t = see(pinged([row(T0, { sums: OTHERS })]).state, N + 5_000, [row(N, { sums: { ...WHOLE, hasOthers: true } })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ read: 39_855, kept: 'whole' }))
  })

  test('before the wait: the run’s counts have the former model’s requests too, so its end is `unknown`', () => {
    // the return lost its cache; with the 30,000 that a request of the former model read it would pass for a whole read
    const run = plus(plus(BASE, 9_000, 31_000), 30_000, 500)
    expect(one(returns(end(pinged([row(T0, { sums: OTHERS })]).state, run).logs)).kept).toBe('unknown')
  })

  test('before a wait between two runs: the next run’s counts have none of them', () => {
    const parked = [row(T0, { sums: OTHERS, status: 'waiting' })]
    const a = end(see(fresh(), T0 + 5_000, parked).state, undefined, T0 + 6_000)
    const b = launchOne(a.state, L, parked)
    const c = measure(b.state, b.id, L + 1_000, PING)
    expect(one(returns(end(c.state, { read: 39_855, write: 197, input: 2 }).logs)).kept).toBe('whole')
    expect(one(returns(end(c.state, { read: 39_855, write: 197, input: 2 }, N, N, OTHER_MODEL).logs)).kept).toBe('unknown')
  })
})

describe('a wait with two lines', () => {
  test('its run ended, the helper stayed listed and was pinged on: each line has its own pings', () => {
    const first = end(pinged().state, BASE, L + 5_000)
    expect(one(returns(first.logs))).toEqual(expect.objectContaining({ gen: T0, pings: 1, spent: COST, kept: 'none' }))
    const l = L + 1_000 + DUE
    const b = launchOne(first.state, l, [waiting])
    const c = measure(b.state, b.id, l + 1_000, PING)
    const e = end(c.state, { read: 39_855, write: 197, input: 2 }, l + 60_000)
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

  test('a state with no wait gives no line, and stays but for what is known of first runs', () => {
    const e = endWaits(fresh(), AT)
    expect([e.logs, e.state]).toEqual([[], { ...fresh(), since: null }])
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
  test('with a last request that no tick saw: the run’s counts give it', () => {
    const e = end(pinged().state, WHOLE, N + 5_000, N)
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ at: N + 5_000, nextAt: N, read: 39_855, write: 197, kept: 'whole' }))
    expect(waitsOf(e.state)).toEqual([])
  })

  test('with no time for that request: the last reading before it, less the time a request takes to show', () => {
    const a = see(pinged().state, N - 5_000, [waiting])
    const e = end(a.state, WHOLE)
    expect(one(returns(e.logs)).nextAt).toBe(N - 15_000)
  })

  test('a list that still shows the old request gives no time either', () => {
    const a = see(pinged().state, N - 5_000, [waiting])
    expect(one(returns(end(a.state, WHOLE, N + 5_000, T0).logs)).nextAt).toBe(N - 15_000)
  })

  test('with no further request: `none`, with no time and no counts', () => {
    const line = one(returns(end(pinged().state, BASE).logs))
    expect(line).toEqual(expect.objectContaining({ pings: 1, spent: COST, kept: 'none' }))
    expect([line.nextAt, line.read, line.write, line.input]).toEqual([undefined, undefined, undefined, undefined])
  })

  test('of a helper woken again: the run’s counts are not the list’s, so `unknown`', () => {
    // its first run ended, then it was woken: the list's sums hold both runs
    const first = see(fresh(), T0 + 5_000, [row(T0 - 60_000, { sums: { read: 0, write: 30_000, input: 5 } })])
    const done = end(first.state, { read: 0, write: 30_000, input: 5 }, T0 + 6_000)
    const gone = see(done.state, T0 + 10_000, [])
    // a request of the second run, made after the first one ended
    const second = [row(T0 + 12_000, { sums: BASE })]
    const again = see(gone.state, T0 + 15_000, second)
    const b = launchOne(again.state, L + 12_000, second)
    const c = measure(b.state, b.id, L + 13_000, PING)
    // these would pass for a return that read its cache, were this the first run
    expect(one(returns(end(c.state, WHOLE).logs)).kept).toBe('unknown')
    // and the waiting request alone, were it of the first run
    expect(one(returns(end(c.state, { read: 39_700, write: 191, input: 2 }).logs)).kept).toBe('unknown')
  })

  test('a helper that stays listed and is woken is measured no more at its end', () => {
    const done = end(see(fresh(), T0 + 1_000, [row(T0 - 60_000, { sums: BASE })]).state, BASE, T0 + 2_000)
    const second = [row(T0 + 3_000, { sums: BASE })]
    const a = see(done.state, T0 + 5_000, second)
    const b = launchOne(a.state, L + 3_000, second)
    const c = measure(b.state, b.id, L + 4_000, PING)
    expect(one(returns(end(c.state, WHOLE).logs)).kept).toBe('unknown')
  })

  test('a wait between two runs: the next run is all that came after it, so its counts are the growth', () => {
    // the run ended with the request at T0, and the helper waits on background work it owns
    const old = [row(T0, { sums: BASE, startTime: T0 - 600_000, status: 'waiting' })]
    const first = see(fresh(), T0 + 5_000, old)
    const parked = end(first.state, undefined, T0 + 6_000)
    const b = launchOne(parked.state, L, old)
    const c = measure(b.state, b.id, L + 1_000, PING)
    const e = end(c.state, { read: 39_855, write: 197, input: 2 }, N + 5_000, N)
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ nextAt: N, read: 39_855, write: 197, input: 2, kept: 'whole' }))
  })

  test('such a wait is measured also when the list gave no sums', () => {
    const bare = [row(T0, { status: 'waiting' })]
    const parked = end(see(fresh(), T0 + 5_000, bare).state, undefined, T0 + 6_000)
    const b = launchOne(parked.state, L, bare)
    const c = measure(b.state, b.id, L + 1_000, PING)
    expect(one(returns(end(c.state, { read: 9_000, write: 31_000, input: 2 }, N, N).logs)).kept).toBe('lost')
  })

  test('of a helper that started before the plugin could see it: `unknown`', () => {
    const old = row(T0, { sums: BASE, startTime: T0 - 600_000 })
    const e = end(pinged([old]).state, WHOLE, N + 5_000, N)
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ nextAt: N, kept: 'unknown' }))
  })

  test('its returns before the last one are measured all the same', () => {
    const old = row(T0, { sums: BASE, startTime: T0 - 600_000 })
    const t = see(pinged([old]).state, N + 5_000, [row(N, { sums: WHOLE, startTime: T0 - 600_000 })])
    expect(one(returns(t.logs)).kept).toBe('whole')
  })

  test('before the list has a return that a tick saw: the run’s counts give it', () => {
    const a = see(pinged().state, N, [row(N, { sums: BASE })])
    const e = end(a.state, WHOLE)
    expect(one(returns(e.logs))).toEqual(expect.objectContaining({ nextAt: N, read: 39_855, kept: 'whole' }))
  })

  test('with no counts of the run: `unknown`', () => {
    expect(one(returns(end(pinged().state, undefined).logs)).kept).toBe('unknown')
  })

  test('with a ping in flight: the line comes once the ping is settled', () => {
    const a = launched()
    const e = end(a.state, WHOLE, L + 2_000, L + 1_500)
    expect(returns(e.logs)).toEqual([])
    const late = measure(e.state, a.id, L + 1_000, PING)
    const t = see(late.state, L + 10_000, [])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ pings: 1, spent: COST, nextAt: L + 1_500, kept: 'whole' }))
  })

  test('a list that still names the ended helper, with its old sums, takes nothing back', () => {
    const a = launched()
    const e = end(a.state, WHOLE, L + 2_000, L + 1_500)
    const b = see(e.state, L + 5_000, [waiting])
    const late = measure(b.state, a.id, L + 1_000, PING)
    const t = see(late.state, L + 10_000, [])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ read: 39_855, kept: 'whole' }))
  })

  test('of a helper with no ping: no line, and no wait', () => {
    const a = see(fresh(), T0 + 5_000, [waiting])
    const e = end(a.state, WHOLE)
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
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, BASE, T0 + 6_000)
    expect(small(parked(ended.state, [waiting]))).toEqual([['lost', undefined]])
  })

  test('the same when only the list at the end named that request', () => {
    const last = [row(T0 + 7_000, { sums: BASE })]
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, BASE, T0 + 8_000, T0 + 7_000)
    expect(small(parked(see(ended.state, T0 + 10_000, last).state, last, T0 + 7_000))).toEqual([['lost', undefined]])
  })

  test('a last request that neither the list nor a tick showed is not known: `unknown`', () => {
    const last = [row(T0 + 7_000, { sums: BASE })]
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, BASE, T0 + 8_000)
    expect(small(parked(see(ended.state, T0 + 10_000, last).state, last, T0 + 7_000))).toEqual([['unknown', undefined]])
    expect({ ...end(fresh(), BASE).state.ended }).toEqual({ [ID]: 0 })
  })
})

describe('which run a wait is of', () => {
  test('a request of the next run is not one of the run that ended, also when the clock went back', () => {
    // the first run ended with the request at T0, and the next one's requests have earlier times
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, BASE, T0 + 6_000)
    const at = T0 - 20_000
    const next = [row(at, { sums: BASE })]
    const b = launchOne(see(ended.state, at + 5_000, next).state, at + DUE, next)
    const c = measure(b.state, b.id, at + DUE + 1_000, PING)
    // the helper is stopped while it waits: its run's counts are the waiting request itself
    expect(one(returns(end(c.state, { read: 39_855, write: 197, input: 2 }).logs)).kept).toBe('unknown')
  })

  /** a helper with one ping, first seen at `at`, and the end of that run with a whole read in its counts */
  const run = (state: CoreState, at: number, startTime = T0) => {
    const agents = [row(at, { sums: BASE, startTime })]
    const b = launchOne(see(state, at + 5_000, agents).state, at + DUE, agents)
    const c = measure(b.state, b.id, at + DUE + 1_000, PING)
    return one(returns(end(c.state, WHOLE, at + 330_000, at + 325_000).logs)).kept
  }
  test('a first run whose last request nothing showed: the next run is not taken for the first', () => {
    const before = see(fresh(), T0, []).state
    expect(run(before, T0 + 10_000)).toBe('whole')
    // its only request came and went between two ticks, and the list at its end did not name it
    expect(run(end(before, BASE, T0 + 3_000).state, T0 + 10_000)).toBe('unknown')
  })
  test('the same for a helper that ended before ends could be missed, also with a new start time', () => {
    const ended = end(see(fresh(), T0 + 5_000, [waiting]).state, BASE, T0 + 6_000, T0).state
    const known = see(copy(forgetEnds(ended)), T0 + 10_000, []).state
    expect({ ...known.ended }).toEqual({ [ID]: 0 })
    expect(run(known, T0 + 20_000, T0 + 19_000)).toBe('unknown')
  })

  const PARKED = [row(T0, { sums: BASE, status: 'waiting' })]
  /** a helper that waits after its run ended, `forget` applied to what the plugin knows, and the counts of its next run */
  const next = (forget: (state: CoreState) => CoreState) => {
    const ended = end(see(fresh(), T0 + 5_000, PARKED).state, BASE, T0 + 6_000)
    const b = launchOne(ended.state, L, PARKED)
    const c = copy(forget(measure(b.state, b.id, L + 1_000, PING).state))
    return one(returns(end(c, { read: 39_855, write: 197, input: 2 }).logs)).kept
  }
  test('the run that ends next is the one after the wait: its counts are the growth', () => {
    expect(next(state => state)).toBe('whole')
  })
  test('the same after a /clear: the plugin heard each end', () => {
    expect(next(forgetSums)).toBe('whole')
  })
  test('ends that can have been missed: another run can lie between, so `unknown`', () => {
    expect(next(forgetEnds)).toBe('unknown')
  })

  for (const [name, forget] of [['a /clear', forgetSums], ['ends that can have been missed', forgetEnds]] as const) {
    test(`after ${name}, no helper known by then is in its first run`, () => {
      // with a wait that is on
      const a = see(copy(forget(pinged().state)), L + 10_000, [waiting])
      expect(one(returns(end(a.state, WHOLE).logs)).kept).toBe('unknown')
      // before its wait
      const b = launchOne(see(copy(forget(see(fresh(), T0 + 5_000, [waiting]).state)), T0 + 10_000, [waiting]).state, L, [waiting])
      const c = measure(b.state, b.id, L + 1_000, PING)
      expect(one(returns(end(c.state, WHOLE).logs)).kept).toBe('unknown')
    })

    test(`after ${name}, one that was gone and comes back is not either, and one that starts later is`, () => {
      const known = copy(forget(see(fresh(), T0 + 5_000, [waiting]).state))
      for (const [startTime, kept] of [[T0, 'unknown'], [T0 + 9_999, 'unknown'], [T0 + 11_000, 'whole']] as const) {
        const agents = [row(T0 + 12_000, { sums: BASE, startTime })]
        const b = launchOne(see(see(known, T0 + 10_000, []).state, T0 + 15_000, agents).state, L + 12_000, agents)
        const c = measure(b.state, b.id, L + 13_000, PING)
        expect(one(returns(end(c.state, WHOLE).logs)).kept).toBe(kept)
      }
    })
  }

  test('ends that can have been missed: the sums stay, so a return that the list shows next is measured', () => {
    const t = see(copy(forgetEnds(pinged().state)), N + 5_000, [row(N, { sums: WHOLE })])
    expect(one(returns(t.logs)).kept).toBe('whole')
  })

  test('after a /clear before the first tick, a helper that started by then is not in its first run', () => {
    expect([run(fresh(), T0), run(copy(forgetSums(fresh())), T0)]).toEqual(['whole', 'unknown'])
  })
  test('a state that never ticked has missed no end, and is left as it is', () => {
    expect(forgetEnds(fresh())).toEqual(fresh())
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

  test('after a /clear the end of a helper is not measured', () => {
    const s = forgetSums(pinged().state)
    const a = see(s, L + 10_000, [waiting])
    expect(one(returns(end(a.state, WHOLE).logs)).kept).toBe('unknown')
  })

  test('a state from an older version gives `unknown`, not an error', () => {
    const old = copy(pinged().state)
    delete old.waits
    delete old.since
    for (const h of Object.values(old.helpers)) delete h.first
    const t = see(old, N + 5_000, [row(N, { sums: WHOLE })])
    expect(returns(t.logs)).toEqual([])
    expect(end(old, WHOLE).logs).toEqual([])
  })

  test('the waits survive JSON and back, and no function changes its input', () => {
    const { state } = pinged()
    const before = copy(state)
    end(state, WHOLE)
    forgetSums(state)
    endWaits(state, N)
    see(state, N + 5_000, [row(N, { sums: WHOLE })])
    forgetEnds(state)
    expect(state).toEqual(before)
    expect(see(copy(state), N + 5_000, [row(N, { sums: WHOLE })])).toEqual(see(state, N + 5_000, [row(N, { sums: WHOLE })]))
  })

  test('a helper with an id that names a property of an object', () => {
    const agents = [row(T0, { sums: BASE }, '__proto__')]
    const first = tick(initialState('s', calibration()), { now: T0 + 5_000, agents, config: cfg })
    const b = launchOne(first.state, L, agents)
    const c = measure(b.state, b.id, L + 1_000, PING)
    const e = helperEnded(c.state, { helperId: '__proto__', sums: WHOLE, model: MODEL, at: N, listAt: N, config: cfg })
    expect(one(returns(e.logs)).kept).toBe('whole')
  })
})

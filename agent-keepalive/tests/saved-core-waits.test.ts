// the waits with a ping, from the launch to their `return` line, in the core.
// docs/design.md, "What the pings saved". made-up ids and round numbers only.
import { describe, expect, test } from 'claude-code/testing'
import { discardUnsent, forgetSums, helperEnded, initialState, tick } from '../hooks/core'
import type { AgentStatus, AgentView, CoreState, LogRecord, Sums } from '../hooks/core'
import { DUE, MODEL, SESSION, T0, calibration, config, copy, fail, fresh, helper, launchOne, lines, measure, one, refuse, tickAt, usage } from './core-fixtures'

const cfg = config()
const ID = 'helper-a'

/** the sums the list shows while the helper waits, and after a return that read its cache */
const BASE: Sums = { read: 100_000, write: 40_000, input: 10 }
const plus = (s: Sums, read: number, write: number, input = 2): Sums => ({ read: s.read + read, write: s.write + write, input: s.input + input })
const WHOLE = plus(BASE, 39_855, 197)

/** reused: prefix 39943; at the read price 0.05 its cost is 2080.75 */
const PING = usage({ read: 39_855, write: 0, input: 88 })
const COST = 2_080.75

const L = T0 + DUE
/** the helper's next request starts here */
const N = T0 + 330_000

type Row = { sums?: Sums; status?: AgentStatus; startTime?: number }
const row = (at: number, { sums, status, startTime = T0 }: Row = {}, id = ID): AgentView => ({
  ...helper(id, at, { status }),
  startTime,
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
const end = (state: CoreState, sums: Sums | undefined, at = N + 5_000, listAt?: number) =>
  helperEnded(state, { helperId: ID, sums, at, listAt, config: cfg })
const waitsOf = (state: CoreState) => Object.values(state.waits ?? {})

describe('the `return` line', () => {
  test('is written at the next request, with what the cache did and what the pings cost', () => {
    const t = see(pinged().state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(returns(t.logs)).toEqual([
      {
        v: 1, at: N + 5_000, event: 'return', session: SESSION, helper: ID, gen: T0, model: MODEL, ttl: '5m',
        nextAt: N, pings: 1, spent: COST, prefix: 39_943, read: 39_855, write: 197, input: 2, kept: 'whole',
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

  test('counts two requests in one growth against the cache', () => {
    const lost = plus(plus(BASE, 9_000, 31_000), 40_000, 300)
    const t = see(pinged().state, N + 5_000, [row(N, { sums: lost })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ read: 49_000, write: 31_300, input: 4, kept: 'lost' }))
  })

  test('says `part` when the last ping read a part, and the return read that part', () => {
    const a = launched()
    const part = measure(a.state, a.id, L + 1_000, usage({ read: 20_000, write: 0, input: 20_000 }))
    const t = see(part.state, N + 5_000, [row(N, { sums: plus(BASE, 20_000, 20_200) })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ prefix: 40_000, kept: 'part' }))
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

  test('two pings of one wait count together, the last one gives the prefix and the part', () => {
    const a = launched()
    const first = measure(a.state, a.id, L + 1_000, PING)
    const l = L + 1_000 + DUE
    const agents = [waiting]
    const b = launchOne(first.state, l, agents)
    const second = measure(b.state, b.id, l + 1_000, usage({ read: 20_000, write: 0, input: 20_000 }))
    const t = see(second.state, l + 100_000, [row(l + 95_000, { sums: plus(BASE, 20_000, 20_200) })])
    expect(one(returns(t.logs))).toEqual(expect.objectContaining({ pings: 2, spent: COST + 21_000, prefix: 40_000, kept: 'part' }))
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
    expect([e.logs, waitsOf(e.state), { ...e.state.ended }]).toEqual([[], [], { [ID]: N + 5_000 }])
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
    see(state, N + 5_000, [row(N, { sums: WHOLE })])
    expect(state).toEqual(before)
    expect(see(copy(state), N + 5_000, [row(N, { sums: WHOLE })])).toEqual(see(state, N + 5_000, [row(N, { sums: WHOLE })]))
  })

  test('a helper with an id that names a property of an object', () => {
    const agents = [row(T0, { sums: BASE }, '__proto__')]
    const first = tick(initialState('s', calibration()), { now: T0 + 5_000, agents, config: cfg })
    const b = launchOne(first.state, L, agents)
    const c = measure(b.state, b.id, L + 1_000, PING)
    const e = helperEnded(c.state, { helperId: '__proto__', sums: WHOLE, at: N, listAt: N, config: cfg })
    expect(one(returns(e.logs)).kept).toBe('whole')
  })
})

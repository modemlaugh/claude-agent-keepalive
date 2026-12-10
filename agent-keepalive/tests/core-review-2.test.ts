// the core's second review: B-r2-1 (a ping mapped to an earlier ping's row), B-r2-2 (a ping's
// result read from its row's cumulative usage) and B-r2-3 (the memory of 10 ping starts in place of
// the rule of Generations). docs/design.md, "Edge cases", "From the first reviews".
import { describe, expect, test } from 'claude-code/testing'
import { launched, pingEnded, stepFinished, stepStarted } from '../hooks/core'
import type { AgentView, CoreState, Usage } from '../hooks/core'
import { DUE, REUSED, T0, config, copy, end, fresh, helper, launchOne, lines, measure, one, pingRow, tickAt } from './core-fixtures'

const H = 'helper-a'
const L0 = T0 + DUE
const R0 = L0 + 1_000

type RowOptions = {
  status?: AgentView['status']
  /** the row's `startTime`; left out when not given */
  startTime?: number
  /** the row's `lastRequest.at`; `null` gives it no `lastRequest` */
  at?: number | null
  /** the engine's cumulative usage of the agent, which the core must not read */
  usage?: Usage[]
}

/** an own ping row of `H` */
function row(id: string, o: RowOptions = {}): AgentView {
  const r = pingRow(id, H, o.at === undefined ? null : o.at)
  r.status = o.status ?? 'running'
  if (o.startTime !== undefined) r.startTime = o.startTime
  if (o.usage !== undefined) (r as AgentView & { usage?: Usage[] }).usage = o.usage
  return r
}

describe('B-r2-1: a ping with no id yet is mapped only to a row that started at or after its launch', () => {
  // ping-1 starts at L0 + 500, renews the cache at R0 and ends; its row stays listed as `completed`
  const afterPing1 = (): CoreState => {
    let s = launchOne(fresh(), L0, [helper(H, T0)], 'ping-1').state
    s = measure(s, 'ping-1', R0, REUSED).state
    return end(s, 'ping-1', R0 + 2_000).state
  }
  const stale = row('ping-1', { status: 'completed', startTime: L0 + 500, at: R0, usage: [REUSED] })
  // ping-2 is due 270 s after the base R0
  const L1 = R0 + DUE

  test('slow spawn: the next tick does not map the new launch to the ended row of the earlier ping', () => {
    const t1 = tickAt(afterPing1(), L1, [helper(H, T0), stale])
    const key = one(t1.launches).key
    // the spawn of ping-2 has not answered yet, and its row is not listed yet
    const t2 = tickAt(t1.state, L1 + 5_000, [helper(H, T0), stale])
    expect(t2.state.pings[key]?.pingId).toBeUndefined()
    expect(lines(t2.logs, 'ping')).toEqual([])
  })

  test('slow spawn, harm: the real ping keeps its id, its renewal counts, and the helper is not marked cold', () => {
    const t1 = tickAt(afterPing1(), L1, [helper(H, T0), stale])
    const key = one(t1.launches).key
    const t2 = tickAt(t1.state, L1 + 5_000, [helper(H, T0), stale])
    // the spawn answers ping-2; its first step reuses the prefix at L1 + 6000
    let s = launched(t2.state, { key, pingId: 'ping-2', at: L1 + 5_500, config: config() }).state
    expect(s.pings[key]?.pingId).toBe('ping-2')
    const m = measure(s, 'ping-2', L1 + 6_000, REUSED)
    s = end(m.state, 'ping-2', L1 + 8_000).state
    const live = row('ping-2', { status: 'completed', startTime: L1 + 5_200, at: L1 + 6_000, usage: [REUSED] })
    const t3 = tickAt(s, L1 + 10_000, [helper(H, T0), stale, live])
    // the first tick at the launch's deadline, and the one after it
    const t4 = tickAt(t3.state, L1 + 60_000, [helper(H, T0), stale, live])
    const t5 = tickAt(t4.state, L1 + 65_000, [helper(H, T0), stale, live])
    const all = [...t2.logs, ...m.logs, ...t3.logs, ...t4.logs, ...t5.logs]
    expect(lines(all, 'ping').map(l => [l.ping, l.requestAt, l.delayMs])).toEqual([['ping-2', L1 + 6_000, 6_000]])
    expect(lines(all, 'stop', 'cold')).toEqual([])
    expect(t5.state.helpers[H]?.base).toBe(L1 + 6_000)
    expect(t5.state.helpers[H]?.spent).toBe(12_000)
    expect(t4.stops).toEqual([])
  })

  test('reload (the spawn answer is lost): both rows listed, the tick maps the one that started after the launch', () => {
    const t1 = tickAt(afterPing1(), L1, [helper(H, T0), stale])
    const key = one(t1.launches).key
    const ping2 = row('ping-2', { status: 'completed', startTime: L1 + 500, at: L1 + 1_000, usage: [REUSED] })
    const t2 = tickAt(copy(t1.state), L1 + 5_000, [helper(H, T0), stale, ping2])
    expect(t2.state.pings[key]?.pingId).toBe('ping-2')
    // the row's usage is not read: nothing is measured at the tick
    expect(lines(t2.logs, 'ping')).toEqual([])
    expect(t2.state.helpers[H]?.spent).toBe(6_000)
    // the wiring delivers the held events of ping-2 once the tick mapped it
    const m = measure(t2.state, 'ping-2', L1 + 1_000, REUSED)
    expect(lines(m.logs, 'ping').map(l => [l.ping, l.requestAt])).toEqual([['ping-2', L1 + 1_000]])
    // ping-1's tokens are not counted a second time: the generation spent 6000 on each ping
    expect(m.state.helpers[H]?.spent).toBe(12_000)
  })

  test('a row with no startTime is not mapped from the list; the spawn answer maps the ping', () => {
    const t0 = tickAt(fresh(), L0, [helper(H, T0)])
    const key = one(t0.launches).key
    const t1 = tickAt(t0.state, L0 + 5_000, [helper(H, T0), row('ping-1', { at: L0 + 1_000 })])
    expect(t1.state.pings[key]?.pingId).toBeUndefined()
    expect(launched(t1.state, { key, pingId: 'ping-1', at: L0 + 5_500, config: config() }).state.pings[key]?.pingId).toBe('ping-1')
  })

  test('a row with no startTime beside the ended row of an earlier ping: neither is mapped', () => {
    const t1 = tickAt(afterPing1(), L1, [helper(H, T0), stale])
    const key = one(t1.launches).key
    const t2 = tickAt(t1.state, L1 + 5_000, [helper(H, T0), stale, row('ping-2', { at: L1 + 1_000 })])
    expect(t2.state.pings[key]?.pingId).toBeUndefined()
  })

  test('the row of an earlier ping that never made a request is not taken', () => {
    // ping-1 ends with no request (an early end); its row stays listed, with no lastRequest
    let s = launchOne(fresh(), L0, [helper(H, T0)], 'ping-1').state
    s = end(s, 'ping-1', L0 + 3_000).state
    const old = row('ping-1', { status: 'completed', startTime: L0 + 500 })
    // the helper's next real request, and its ping time
    const T1 = T0 + 1_000_000
    s = tickAt(s, T1, [helper(H, T1), old]).state
    const t1 = tickAt(s, T1 + DUE, [helper(H, T1), old])
    const key = one(t1.launches).key
    const t2 = tickAt(t1.state, T1 + DUE + 5_000, [helper(H, T1), old])
    expect(t2.state.pings[key]?.pingId).toBeUndefined()
    expect(launched(t2.state, { key, pingId: 'ping-2', at: T1 + DUE + 5_500, config: config() }).state.pings[key]?.pingId).toBe('ping-2')
  })

  test('the row of a ping dropped at its deadline before launched named it is not taken, nor stopped', () => {
    const t0 = tickAt(fresh(), L0, [helper(H, T0)])
    // the spawn never answered and no row was listed: the deadline drops the launch
    const d = tickAt(t0.state, L0 + 60_000, [helper(H, T0)])
    expect(one(lines(d.logs, 'ping', 'deadline')).ping).toBeUndefined()
    // that ping's row shows up later, with its request and its usage
    const old = row('ping-1', { status: 'completed', startTime: L0 + 500, at: L0 + 1_000, usage: [REUSED] })
    const T1 = T0 + 1_000_000
    const s = tickAt(d.state, T1, [helper(H, T1), old]).state
    const t1 = tickAt(s, T1 + DUE, [helper(H, T1), old])
    const key = one(t1.launches).key
    const t2 = tickAt(t1.state, T1 + DUE + 5_000, [helper(H, T1), old])
    expect(t2.state.pings[key]?.pingId).toBeUndefined()
    expect(lines(t2.logs, 'ping')).toEqual([])
    // its deadline stops no agent: the wiring cannot name it
    const t3 = tickAt(t2.state, T1 + DUE + 60_000, [helper(H, T1), old])
    expect(t3.stops).toEqual([])
    expect(one(lines(t3.logs, 'ping', 'deadline')).ping).toBeUndefined()
  })

  test('control: a row that started at the launch maps the ping; its deadline stops it; the launch failures reset', () => {
    const t0 = tickAt(fresh(), L0, [helper(H, T0)])
    const key = one(t0.launches).key
    const s0 = copy(t0.state)
    s0.helpers[H]!.launchFailures = 1
    const t1 = tickAt(s0, L0 + 5_000, [helper(H, T0), row('ping-1', { startTime: L0 })])
    expect(t1.state.pings[key]?.pingId).toBe('ping-1')
    expect(t1.state.helpers[H]?.launchFailures).toBe(0)
    // the spawn's answer that comes after changes nothing
    expect(launched(t1.state, { key, pingId: 'ping-9', at: L0 + 5_500, config: config() }).state.pings[key]?.pingId).toBe('ping-1')
    const t2 = tickAt(t1.state, L0 + 60_000, [helper(H, T0), row('ping-1', { startTime: L0 })])
    expect(t2.stops).toEqual(['ping-1'])
  })
})

describe("B-r2-2: a ping's result is read only from its own step records", () => {
  test('the step result that reports a server-side tool still marks the helper server-tools', () => {
    const t0 = tickAt(fresh(), L0, [helper(H, T0)])
    const key = one(t0.launches).key
    // the spawn has not answered; the ping ran its step (held by the wiring); the row shows its usage
    const t1 = tickAt(t0.state, L0 + 5_000, [helper(H, T0), row('ping-1', { startTime: L0 + 300, at: L0 + 1_000, usage: [REUSED] })])
    expect(lines(t1.logs, 'ping')).toEqual([])
    // the spawn answers; the wiring delivers the held events in order
    let s = launched(t1.state, { key, pingId: 'ping-1', at: L0 + 5_500, config: config() }).state
    s = stepStarted(s, { pingId: 'ping-1', index: 0, at: L0 + 1_000 }).state
    const f = stepFinished(s, { pingId: 'ping-1', index: 0, at: L0 + 3_000, usage: REUSED, serverToolUses: 1, config: config() })
    expect(lines(f.logs, 'ping').map(l => [l.ping, l.read, l.outcome])).toEqual([['ping-1', 99_000, 'reused']])
    s = end(f.state, 'ping-1', L0 + 5_600).state
    expect(s.helpers[H]?.permanent).toBe('server-tools')
    // the helper's next real request: a new generation, and its ping time
    const later = T0 + 1_000_000
    const t2 = tickAt(s, later, [helper(H, later)])
    const t3 = tickAt(t2.state, later + DUE, [helper(H, later)])
    expect(t3.launches).toEqual([])
  })

  test("a mapped ping whose row shows usage, and whose step result never comes, fails at its deadline", () => {
    const t0 = tickAt(fresh(), L0, [helper(H, T0)])
    const ended = row('ping-1', { status: 'completed', startTime: L0 + 300, at: L0 + 1_000, usage: [REUSED, REUSED] })
    const t1 = tickAt(copy(t0.state), L0 + 5_000, [helper(H, T0), ended])
    expect(one(Object.values(t1.state.pings)).measured).toBe(false)
    expect(t1.state.helpers[H]?.spent).toBe(0)
    expect(t1.state.calibration.delays).toEqual([])
    const t2 = tickAt(t1.state, L0 + 60_000, [helper(H, T0), ended])
    expect(t2.stops).toEqual(['ping-1'])
    expect(lines(t2.logs, 'ping').map(l => [l.ping, l.outcome, l.reason])).toEqual([['ping-1', 'failed', 'deadline']])
    expect(t2.state.helpers[H]?.warm).toBe(false)
    expect(t2.state.helpers[H]?.spent).toBe(0)
  })

  test('the report of a mapped ping whose result never came is an early end, not a measure from the row', () => {
    const t0 = tickAt(fresh(), L0, [helper(H, T0)])
    const ended = row('ping-1', { status: 'completed', startTime: L0 + 300, at: L0 + 1_000, usage: [REUSED] })
    const t1 = tickAt(t0.state, L0 + 5_000, [helper(H, T0), ended])
    const e = pingEnded(t1.state, { pingId: 'ping-1', status: 'completed', at: L0 + 6_000, config: config() })
    expect(lines(e.logs, 'ping').map(l => [l.ping, l.outcome, l.reason])).toEqual([['ping-1', 'failed', 'ended-early']])
  })
})

describe('B-r2-3: a listed own ping row of the helper is not a new generation, however many rows are listed', () => {
  // each ping reuses the prefix; every ended ping row stays listed; the helper row shows the newest
  // ping's request. `skewMs` is how much later the row's request start is than the step time the
  // wiring reads.
  type Run = { pings: number; firstReset?: number; stops: string[] }
  function run(order: 'oldest-first' | 'newest-first', skewMs: number, hours: number): Run {
    let s = fresh()
    const rows: AgentView[] = []
    let helperAt = T0
    let pings = 0
    let firstReset: number | undefined
    const stops: string[] = []
    for (let now = T0 + 5_000; now <= T0 + hours * 3_600_000; now += 5_000) {
      const listed = order === 'newest-first' ? [...rows].reverse() : rows
      const t = tickAt(s, now, [helper(H, helperAt), ...listed])
      for (const l of lines(t.logs, 'stop')) stops.push(String(l.reason))
      if (t.state.helpers[H]!.gen !== T0 && firstReset === undefined) firstReset = pings
      s = t.state
      if (t.launches.length === 1) {
        const id = `ping-${String(++pings).padStart(2, '0')}`
        s = launched(s, { key: one(t.launches).key, pingId: id, at: now, config: config() }).state
        s = measure(s, id, now + 1_000, REUSED).state
        s = end(s, id, now + 2_500).state
        rows.push(row(id, { status: 'completed', startTime: now + 500, at: now + 1_000 + skewMs }))
        helperAt = now + 1_000 + skewMs
      }
    }
    return { pings, firstReset, stops }
  }

  for (const order of ['oldest-first', 'newest-first'] as const) {
    for (const skewMs of [0, 2]) {
      test(`${order}, row start ${skewMs} ms after the step time: 20 pings, then exhausted`, () => {
        const r = run(order, skewMs, 6)
        expect(r.firstReset).toBeUndefined()
        expect(r.pings).toBe(20)
        expect(r.stops).toEqual(['exhausted'])
      })
    }
  }

  test('the memory keeps the newest starts: once all the rows leave the list, the newest ping request is still known', () => {
    // 12 pings in one wait, their rows listed in either order; then, on any of the next 12 ticks
    // after a tick listed the newest row, the engine drops every ping row while the helper row still
    // shows the newest ping's request. (a row that no tick listed, with a start other than the step
    // time, is the review's NOTE B-r2-4, not this case.)
    for (const order of ['oldest-first', 'newest-first'] as const) {
      for (const skewMs of [0, 2]) {
        let s = fresh()
        const rows: AgentView[] = []
        let helperAt = T0
        let pings = 0
        let now = T0 + 5_000
        for (; pings < 12; now += 5_000) {
          const listed = order === 'newest-first' ? [...rows].reverse() : rows
          const t = tickAt(s, now, [helper(H, helperAt), ...listed])
          s = t.state
          if (t.launches.length === 1) {
            const id = `ping-${String(++pings).padStart(2, '0')}`
            s = launched(s, { key: one(t.launches).key, pingId: id, at: now, config: config() }).state
            s = measure(s, id, now + 1_000, REUSED).state
            s = end(s, id, now + 2_500).state
            rows.push(row(id, { status: 'completed', startTime: now + 500, at: now + 1_000 + skewMs }))
            helperAt = now + 1_000 + skewMs
          }
        }
        expect(s.helpers[H]?.gen).toBe(T0)
        const listed = order === 'newest-first' ? [...rows].reverse() : rows
        for (let k = 1; k <= 12; k++) {
          let w = s
          for (let i = 0; i < k; i++) w = tickAt(w, now + i * 5_000, [helper(H, helperAt), ...listed]).state
          const gone = tickAt(w, now + k * 5_000, [helper(H, helperAt)])
          expect([order, skewMs, k, gone.state.helpers[H]?.gen, gone.state.helpers[H]?.spent]).toEqual([order, skewMs, k, T0, 72_000])
        }
      }
    }
  })
})

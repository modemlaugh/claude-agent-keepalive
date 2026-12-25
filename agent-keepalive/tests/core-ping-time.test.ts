// docs/design.md, "The ping time": wait, due and cold; slots and order; the
// back-off; the give-up point; the order within a tick.
import { describe, expect, test } from 'claude-code/testing'
import { tick } from '../hooks/core'
import type { CoreState, LogRecord } from '../hooks/core'
import {
  DUE,
  LATEST,
  REUSED,
  T0,
  calibration,
  config,
  fail,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  near,
  one,
  tickAt,
  usage,
  wholePing,
} from './core-fixtures'

describe('The ping time: wait, due, cold', () => {
  test('before due (base + pingAfterMs): wait, with no line', () => {
    const t = tickAt(fresh(), T0 + DUE - 1, [helper('helper-a', T0)])
    expect(t.launches).toEqual([])
    expect(t.logs).toEqual([])
    expect(t.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test('at due: the ping launches', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)])
    expect(t.launches).toEqual([{ id: 'helper-a@1270000', helperId: 'helper-a' }])
  })
  test('at latest (no measured delay: base + ttlMs - safetyMs - defaultDelayMs): the ping launches', () => {
    const t = tickAt(fresh(), T0 + LATEST, [helper('helper-a', T0)])
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('just after latest: cold, no ping, a stop line and the cold mark (a plugin that first sees a helper after latest)', () => {
    const t = tickAt(fresh(), T0 + LATEST + 1, [helper('helper-a', T0)])
    expect(t.launches).toEqual([])
    expect(t.state.helpers['helper-a']?.mark).toBe('cold')
    const stop = one(lines(t.logs, 'stop', 'cold'))
    expect(stop.helper).toBe('helper-a')
    expect(stop.gen).toBe(T0)
  })
  test('the cold stop line is written once, and no ping follows', () => {
    const t1 = tickAt(fresh(), T0 + LATEST + 1, [helper('helper-a', T0)])
    const t2 = tickAt(t1.state, T0 + LATEST + 6_001, [helper('helper-a', T0)])
    const t3 = tickAt(t2.state, T0 + LATEST + 11_001, [helper('helper-a', T0)])
    expect(t2.logs).toEqual([])
    expect(t3.logs).toEqual([])
    expect(t2.launches).toEqual([])
    expect(t3.launches).toEqual([])
  })
  test('a wait that passes latest between two ticks goes cold (a wake from sleep)', () => {
    const t1 = tickAt(fresh(), T0 + 100_000, [helper('helper-a', T0)])
    expect(t1.launches).toEqual([])
    const t2 = tickAt(t1.state, T0 + 400_000, [helper('helper-a', T0)])
    expect(t2.launches).toEqual([])
    expect(one(lines(t2.logs, 'stop', 'cold')).helper).toBe('helper-a')
  })
  test('latest uses the largest measured delay once there is one', () => {
    // worst delay 20000: latest = base + 300000 - 5000 - 20000 = base + 275000
    const cal = calibration({ delays: [20_000, 5_000] })
    const ok = tickAt(fresh(cal), T0 + 275_000, [helper('helper-a', T0)])
    expect(ok.launches.map(l => l.helperId)).toEqual(['helper-a'])
    const late = tickAt(fresh(cal), T0 + 275_001, [helper('helper-a', T0)])
    expect(late.launches).toEqual([])
    expect(one(lines(late.logs, 'stop', 'cold')).helper).toBe('helper-a')
  })
  test("due uses calibration's current pingAfterMs", () => {
    const cal = calibration({ pingAfterMs: 200_000 })
    expect(tickAt(fresh(cal), T0 + 199_999, [helper('helper-a', T0)]).launches).toEqual([])
    expect(tickAt(fresh(cal), T0 + 200_000, [helper('helper-a', T0)]).launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('after a reused ping, the next ping time counts from the new base', () => {
    const S = T0 + DUE + 1_000
    const r = wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], S, REUSED)
    const t1 = tickAt(r.state, S + DUE - 5_000, [helper('helper-a', T0)])
    expect(t1.launches).toEqual([])
    const t2 = tickAt(t1.state, S + DUE, [helper('helper-a', T0)])
    expect(t2.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
})

describe('The ping time: slots and order', () => {
  // all four due at T0 + 280000. latest: b T0 + 285000, c and d T0 + 290000, a T0 + 295000.
  const four = [
    helper('helper-d', T0 + 5_000),
    helper('helper-a', T0 + 10_000),
    helper('helper-c', T0 + 5_000),
    helper('helper-b', T0),
  ]
  const NOW = T0 + 280_000

  test('at most maxInFlight launch, nearest latest first, ties by ascending helper id', () => {
    const t = tickAt(fresh(), NOW, four)
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-b', 'helper-c', 'helper-d'])
  })
  test('each launch has its own id, from its helper and the time', () => {
    const t = tickAt(fresh(), NOW, four)
    expect(t.launches.map(l => l.id)).toEqual(['helper-b@1280000', 'helper-c@1280000', 'helper-d@1280000'])
  })
  test('a due ping with no slot logs one no-slot skip line per generation', () => {
    const t1 = tickAt(fresh(), NOW, four)
    const skip = one(lines(t1.logs, 'skip', 'no-slot'))
    expect(skip.helper).toBe('helper-a')
    expect(skip.gen).toBe(T0 + 10_000)
    const t2 = tickAt(t1.state, NOW + 5_000, four)
    expect(t2.launches).toEqual([])
    expect(lines(t2.logs, 'skip')).toEqual([])
  })
  test('a due ping that gets no slot until its latest passes becomes cold', () => {
    let s = tickAt(fresh(), NOW, four).state
    const logs: LogRecord[] = []
    for (const now of [NOW + 5_000, NOW + 10_000, NOW + 15_000]) {
      const t = tickAt(s, now, four)
      expect(t.launches).toEqual([])
      logs.push(...t.logs)
      s = t.state
    }
    // a's latest is T0 + 295000 = NOW + 15000: still due, no line
    expect(logs).toEqual([])
    const t = tickAt(s, NOW + 20_000, four)
    expect(t.launches).toEqual([])
    expect(one(lines(t.logs, 'stop', 'cold')).helper).toBe('helper-a')
    expect(t.state.helpers['helper-a']?.mark).toBe('cold')
  })
  test('maxInFlight comes from the config; a ping that settled frees its slot for the next tick', () => {
    const cfg = config({ maxInFlight: 1 })
    const agents = [helper('helper-a', T0), helper('helper-b', T0 + 5_000)]
    const a = launchOne(fresh(undefined, cfg), T0 + 275_000, agents, cfg)
    expect(a.helperId).toBe('helper-a')
    expect(one(lines(a.logs, 'skip', 'no-slot')).helper).toBe('helper-b')
    const m = measure(a.state, a.id, T0 + 276_000, REUSED, cfg)
    const t = tickAt(m.state, T0 + 280_000, agents, cfg)
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-b'])
  })
  test('one ping in flight per helper: a due helper with a ping in flight gets no second one', () => {
    const a = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const t = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T0)])
    expect(t.launches).toEqual([])
    expect(Object.keys(t.state.pings)).toHaveLength(1)
  })
})

describe('The ping time: the back-off', () => {
  const three = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]

  test('a failure starts the back-off at backoffBaseMs from the failure', () => {
    const cfg = config()
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-a', T0)], cfg)
    const f = fail(t.state, one(t.launches).id, T0 + DUE + 500, 'api-error', cfg)
    expect(f.state.backoffMs).toBe(30_000)
    expect(f.state.backoffUntil).toBe(T0 + DUE + 30_500)
  })
  test('each next failure doubles it', () => {
    const cfg = config()
    const t = tickAt(fresh(), T0 + DUE, three, cfg)
    expect(t.launches).toHaveLength(3)
    let s: CoreState = t.state
    const seen: number[] = []
    for (const l of t.launches) {
      s = fail(s, l.id, T0 + DUE, 'api-error', cfg).state
      seen.push(s.backoffMs)
    }
    expect(seen).toEqual([30_000, 60_000, 120_000])
    expect(s.backoffUntil).toBe(T0 + DUE + 120_000)
  })
  test('it doubles up to backoffMaxMs', () => {
    const cfg = config({ backoffMaxMs: 100_000 })
    const t = tickAt(fresh(undefined, cfg), T0 + DUE, three, cfg)
    let s: CoreState = t.state
    const seen: number[] = []
    for (const l of t.launches) {
      s = fail(s, l.id, T0 + DUE, 'api-error', cfg).state
      seen.push(s.backoffMs)
    }
    expect(seen).toEqual([30_000, 60_000, 100_000])
  })
  test('a reused ping resets it: the next failure starts again at backoffBaseMs', () => {
    const cfg = config()
    const t = tickAt(fresh(), T0 + DUE, three, cfg)
    const [la, lb, lc] = t.launches
    let s = fail(t.state, la!.id, T0 + DUE, 'api-error', cfg).state
    expect(s.backoffMs).toBe(30_000)
    s = measure(s, lb!.id, T0 + DUE + 1_000, REUSED, cfg).state
    expect(s.backoffMs).toBe(0)
    s = fail(s, lc!.id, T0 + DUE + 3_000, 'api-error', cfg).state
    expect(s.backoffMs).toBe(30_000)
  })
  test('no ping launches during the back-off; a due ping logs one backoff skip line, and launches once it ends', () => {
    const cfg = config()
    // a fails at T0 + 270000: the back-off runs until T0 + 300000.
    // c is due at T0 + 290000, latest T0 + 305000.
    const agents = [helper('helper-a', T0), helper('helper-c', T0 + 20_000)]
    const t0 = tickAt(fresh(), T0 + DUE, agents, cfg)
    let s = fail(t0.state, one(t0.launches).id, T0 + DUE, 'api-error', cfg).state
    const logs: LogRecord[] = []
    for (const now of [T0 + 280_000, T0 + 290_000, T0 + 295_000]) {
      const t = tickAt(s, now, agents, cfg)
      expect(t.launches).toEqual([])
      logs.push(...t.logs)
      s = t.state
    }
    const skip = one(lines(logs, 'skip', 'backoff').filter(l => l.helper === 'helper-c'))
    expect(skip.gen).toBe(T0 + 20_000)
    const t = tickAt(s, T0 + 300_000, agents, cfg)
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-c'])
  })
})

describe('The ping time: the give-up point', () => {
  // the first ping reuses a prefix P = 100000 (read 95000, input 5000) on a
  // 0.05 model: the give-up point is (1.25 - 0.05) * 100000 = 120000.
  // its cost is 5000 + 95000 * 0.05 + 5 * output.
  const S = T0 + DUE + 1_000
  const firstPing = (output: number) =>
    wholePing(fresh(), T0 + DUE, [helper('helper-a', T0)], S, usage({ read: 95_000, write: 0, input: 5_000, output }))

  test('once the spend reaches the give-up point, the next due ping is an exhausted stop instead', () => {
    const r = firstPing(22_050) // cost 120000
    near(r.state.helpers['helper-a']?.spent, 120_000)
    const t = tickAt(r.state, S + DUE, [helper('helper-a', T0)])
    expect(t.launches).toEqual([])
    expect(t.state.helpers['helper-a']?.mark).toBe('exhausted')
    const stop = one(lines(t.logs, 'stop', 'exhausted'))
    expect(stop.helper).toBe('helper-a')
    near(stop.spent, 120_000)
  })
  test('above the give-up point: exhausted', () => {
    const r = firstPing(30_000)
    const t = tickAt(r.state, S + DUE, [helper('helper-a', T0)])
    expect(t.launches).toEqual([])
    expect(t.state.helpers['helper-a']?.mark).toBe('exhausted')
  })
  test('just below the give-up point, the ping launches', () => {
    const r = firstPing(22_049) // cost 119995
    const t = tickAt(r.state, S + DUE, [helper('helper-a', T0)])
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a'])
    expect(lines(t.logs, 'stop')).toEqual([])
  })
  test('the exhausted mark holds for the rest of the generation, with one stop line', () => {
    const r = firstPing(22_050)
    const t1 = tickAt(r.state, S + DUE, [helper('helper-a', T0)])
    const t2 = tickAt(t1.state, S + DUE + 5_000, [helper('helper-a', T0)])
    expect(t2.launches).toEqual([])
    expect(t2.logs).toEqual([])
  })
  test('the first ping of a generation is never held by the rule', () => {
    // a hand-built state: a spend far past the point for this prefix, but no ping launched this generation
    const t = tickAt(fresh(), T0 + 1_000, [helper('helper-a', T0)])
    const h = t.state.helpers['helper-a']!
    const s: CoreState = { ...t.state, helpers: { 'helper-a': { ...h, spent: 500_000, prefix: 100_000, pings: 0 } } }
    const t2 = tickAt(s, T0 + DUE, [helper('helper-a', T0)])
    expect(t2.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
})

describe('The ping time: the give-up point after a reading that misses the helper', () => {
  // the ping is under way while one reading lacks the helper, so the helper that comes back has a new state. its result
  // still counts: a late miss, whose cost of 125000 is above the give-up point of 120000.
  const S = T0 + LATEST + 20_000
  const missed = () => {
    const launched = launchOne(fresh(), T0 + DUE, [helper('helper-a', T0)])
    const gone = tickAt(launched.state, T0 + DUE + 5_000, [])
    expect(gone.state.helpers['helper-a']).toBeUndefined()
    const back = tickAt(gone.state, T0 + DUE + 10_000, [helper('helper-a', T0)])
    return measure(back.state, launched.id, S, usage({ read: 0, write: 100_000, input: 0 }))
  }

  test('the next due ping is an exhausted stop', () => {
    const r = missed()
    near(r.state.helpers['helper-a']?.spent, 125_000)
    expect(r.state.helpers['helper-a']?.base).toBe(S)
    const t = tickAt(r.state, S + r.state.calibration.pingAfterMs, [helper('helper-a', T0)])
    expect(t.launches).toEqual([])
    expect(lines(t.logs, 'stop').map(l => [l.helper, l.reason])).toEqual([['helper-a', 'exhausted']])
    expect(t.state.helpers['helper-a']?.mark).toBe('exhausted')
  })
  test('the ping is in the count of the new state, once', () => {
    expect(missed().state.helpers['helper-a']?.pings).toBe(1)
  })
})

describe('The ping time: order within a tick', () => {
  test('the same input gives the same output', () => {
    const agents = [helper('helper-b', T0), helper('helper-a', T0), helper('helper-c', T0 - 20_000), helper('helper-d', T0 + 5_000)]
    const a = launchOne(fresh(), T0 + 100_000, [helper('helper-e', T0 - 170_000)])
    const input = { now: T0 + DUE, agents, config: config() }
    const one1 = tick(a.state, input)
    const one2 = tick(a.state, input)
    expect(one2).toEqual(one1)
  })
  test('the order of the agent list does not change the output', () => {
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0 - 20_000), helper('helper-d', T0 + 5_000)]
    const forward = tickAt(fresh(), T0 + DUE, agents)
    const backward = tickAt(fresh(), T0 + DUE, [...agents].reverse())
    expect(backward).toEqual(forward)
  })
  test('due pings with the same latest launch in ascending order of helper id', () => {
    const t = tickAt(fresh(), T0 + DUE, [helper('helper-c', T0), helper('helper-a', T0), helper('helper-b', T0)])
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a', 'helper-b', 'helper-c'])
  })
  test('lines of one tick come in ascending order of helper id', () => {
    const t = tickAt(fresh(), T0 + LATEST + 1, [helper('helper-b', T0), helper('helper-a', T0)])
    expect(t.logs.map(l => [l.event, l.helper])).toEqual([
      ['stop', 'helper-a'],
      ['stop', 'helper-b'],
    ])
  })
  test("the tick's lateness is recorded before the ping time: a ping time it moves applies in the same tick", () => {
    // a measured delay of 10000; the second tick runs 20000 after the first: lateness 15000.
    // bound = 300000 - 5000 - 10000 - 5000 - 15000 = 265000
    const cal = calibration({ delays: [10_000] })
    const t1 = tickAt(fresh(cal), T0 + 245_000, [helper('helper-a', T0)])
    expect(t1.launches).toEqual([])
    const t2 = tickAt(t1.state, T0 + 265_000, [helper('helper-a', T0)])
    expect(t2.state.calibration.pingAfterMs).toBe(265_000)
    expect(t2.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('deadlines are checked before launches: the back-off that a deadline starts holds a due ping of the same tick', () => {
    const cfg = config({ maxInFlight: 1 })
    // a's ping launches at T0 + 270000 and never settles: its deadline is T0 + 330000.
    // b is due at T0 + 335000: the slot is free by then, and the back-off has begun.
    const a = launchOne(fresh(undefined, cfg), T0 + DUE, [helper('helper-a', T0)], cfg)
    const t = tickAt(a.state, T0 + 335_000, [helper('helper-a', T0), helper('helper-b', T0 + 65_000)], cfg)
    expect(one(lines(t.logs, 'ping', 'deadline')).helper).toBe('helper-a')
    expect(t.launches).toEqual([])
    expect(lines(t.logs, 'skip').map(l => [l.helper, l.reason])).toEqual([['helper-b', 'backoff']])
  })
})

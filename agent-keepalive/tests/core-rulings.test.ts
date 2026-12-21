// docs/design.md, "Edge cases": one test for each ruling the core owns that
// the other core tests do not pin. the rulings of "The wiring" are not the
// core's.
import { describe, expect, test } from 'claude-code/testing'
import { classify, pingSettled, warmCount } from '../hooks/core'
import type { CoreState, LogRecord } from '../hooks/core'
import {
  DUE,
  LATEST,
  REUSED,
  REWRITTEN,
  T0,
  UNCACHED,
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

const A = [helper('helper-a', T0)]
const L0 = T0 + DUE
const R0 = L0 + 1_000

describe('Edge cases: time and calibration', () => {
  test('a tick that comes earlier than tickMs after the previous one has lateness 0, and records it', () => {
    const t1 = tickAt(fresh(), T0, [])
    const t2 = tickAt(t1.state, T0 + 2_000, [])
    expect(t2.state.calibration.lateness).toEqual([0])
  })
  test('a clock that went back gives lateness 0, and the next tick measures against the earlier time', () => {
    const t1 = tickAt(fresh(), T0, [])
    const t2 = tickAt(t1.state, T0 - 10_000, [])
    expect(t2.state.calibration.lateness).toEqual([0])
    const t3 = tickAt(t2.state, T0 - 3_000, [])
    expect(t3.state.calibration.lateness).toEqual([0, 2_000])
  })
  test('a ping launched on the first tick of a state carries latenessMs 0', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    expect(one(lines(m.logs, 'ping')).latenessMs).toBe(0)
  })
  test('a lateness above jumpMs is no sample, but a ping launched on that tick carries it as latenessMs', () => {
    // the ticks are 170000 apart: lateness 165000, a clock jump
    const t1 = tickAt(fresh(), T0 + 100_000, A)
    const a = launchOne(t1.state, L0, A)
    expect(a.state.calibration.lateness).toEqual([])
    const m = measure(a.state, a.id, R0, REUSED)
    expect(one(lines(m.logs, 'ping')).latenessMs).toBe(165_000)
  })
  test('with no delay sample, the calibration bound uses defaultDelayMs as worstDelayMs', () => {
    // lateness 16000: bound = 300000 - 5000 - 10000 - 5000 - 16000 = 264000
    const t1 = tickAt(fresh(), T0, [])
    const t2 = tickAt(t1.state, T0 + 21_000, [])
    expect(t2.state.calibration.delays).toEqual([])
    expect(t2.state.calibration.pingAfterMs).toBe(264_000)
    const line = one(lines(t2.logs, 'calibrate'))
    expect(line.fromMs).toBe(270_000)
    expect(line.pingAfterMs).toBe(264_000)
  })
  test('with no lateness sample, the calibration bound uses 0 as worstLatenessMs', () => {
    // launched on the first tick: no lateness sample. delay 26000: bound = 300000 - 5000 - 26000 - 5000 - 0 = 264000
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, L0 + 26_000, REUSED)
    expect(m.state.calibration.lateness).toEqual([])
    expect(m.state.calibration.pingAfterMs).toBe(264_000)
    expect(one(lines(m.logs, 'calibrate')).reason).toBe('delay')
  })
  test('one result with a delay sample and a confirmed miss: the delay rule first, then the miss, each with its own line', () => {
    // delay 26000: bound 264000, so 270000 -> 264000; then the miss: 264000 - 15000 = 249000.
    // the miss first would give 255000, and the delay rule would then change nothing.
    const a = launchOne(fresh(calibration({ lateness: [0] })), L0, A)
    const m = measure(a.state, a.id, T0 + 296_000, REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(249_000)
    expect(lines(m.logs, 'calibrate').map(l => [l.reason, l.fromMs, l.pingAfterMs])).toEqual([
      ['delay', 270_000, 264_000],
      ['miss', 264_000, 249_000],
    ])
  })
  test('a rule that changes nothing logs no line: a confirmed miss at pingAfterMinMs', () => {
    const a = launchOne(fresh(calibration({ pingAfterMs: 150_000, lateness: [0] })), T0 + LATEST, A)
    const m = measure(a.state, a.id, T0 + 296_000, REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(150_000)
    expect(lines(m.logs, 'calibrate')).toEqual([])
    // it is still a confirmed miss: the base moves, and nothing is suspended
    expect(m.state.helpers['helper-a']?.base).toBe(T0 + 296_000)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test('a ping is past its deadline at exactly launchAt + deadlineMs', () => {
    const a = launchOne(fresh(), L0, A)
    expect(lines(tickAt(a.state, L0 + 59_999, A).logs, 'ping')).toEqual([])
    expect(one(lines(tickAt(a.state, L0 + 60_000, A).logs, 'ping')).reason).toBe('deadline')
  })
  test('a tick in which several deadlines failed starts the back-off once', () => {
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, agents)
    expect(t1.launches).toHaveLength(3)
    const t2 = tickAt(t1.state, L0 + 65_000, agents)
    expect(lines(t2.logs, 'ping', 'deadline')).toHaveLength(3)
    expect(t2.state.backoffMs).toBe(30_000)
    expect(t2.state.backoffUntil).toBe(L0 + 95_000)
  })
  test('a tick in which several deadlines failed doubles a running back-off once', () => {
    const cfg = config({ maxInFlight: 4 })
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0), helper('helper-d', T0)]
    const t1 = tickAt(fresh(undefined, cfg), L0, agents, cfg)
    expect(t1.launches).toHaveLength(4)
    const s = fail(t1.state, t1.launches[3]!.id, L0, 'api-error', cfg).state
    expect(s.backoffMs).toBe(30_000)
    const t2 = tickAt(s, L0 + 65_000, agents, cfg)
    expect(lines(t2.logs, 'ping', 'deadline')).toHaveLength(3)
    expect(t2.state.backoffMs).toBe(60_000)
    expect(t2.state.backoffUntil).toBe(L0 + 125_000)
  })
  test('a reused ping clears backoffUntil as well as backoffMs: a due ping launches inside the old window', () => {
    const cfg = config()
    // a, b and c launch at L0. a's ping fails: a back-off until L0 + 30000. b's ping reuses the prefix.
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, agents, cfg)
    const [la, lb] = t1.launches
    let s = fail(t1.state, la!.id, L0, 'api-error', cfg).state
    expect(s.backoffUntil).toBe(L0 + 30_000)
    s = measure(s, lb!.id, R0, REUSED, cfg).state
    expect(s.backoffMs).toBe(0)
    // a is still due, and a slot is free
    const t2 = tickAt(s, L0 + 5_000, agents, cfg)
    expect(t2.launches.map(l => l.helperId)).toEqual(['helper-a'])
    expect(lines(t2.logs, 'skip', 'backoff')).toEqual([])
  })
})

describe('Edge cases: usage and outcomes', () => {
  test('classify checks R + W == 0 first: a usage with P = 0 is uncached', () => {
    expect(classify(usage({ read: 0, write: 0, input: 0 }))).toBe('uncached')
    expect(classify(usage({ read: 0, write: 0, input: 0, output: 10 }))).toBe('uncached')
  })
  test("a ping line's spent includes that ping's own cost", () => {
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    near(one(lines(r.logs, 'ping')).spent, 6_000)
    const a = launchOne(r.state, R0 + DUE, A)
    const m = measure(a.state, a.id, R0 + DUE + 1_000, UNCACHED)
    near(one(lines(m.logs, 'ping')).spent, 106_050)
  })
  test("a superseded ping's line carries its own generation as gen", () => {
    const a = launchOne(fresh(), L0, A)
    const T1 = L0 + 3_000
    const t = tickAt(a.state, L0 + 5_000, [helper('helper-a', T1)])
    const line = one(lines(measure(t.state, a.id, L0 + 6_000, REUSED).logs, 'ping'))
    expect(line.superseded).toBe(true)
    expect(line.gen).toBe(T0)
  })
})

describe('Edge cases: the order of the checks for a due ping', () => {
  test('the give-up point comes before the back-off: an exhausted stop, and no backoff skip', () => {
    // a's first ping reuses a prefix of 100000 and costs 120000, the give-up point.
    // then b's ping fails, and starts a back-off that runs past a's next due time.
    const cfg = config({ backoffBaseMs: 400_000 })
    const agents = [helper('helper-a', T0), helper('helper-b', T0)]
    const t1 = tickAt(fresh(undefined, cfg), L0, agents, cfg)
    const [la, lb] = t1.launches
    let s = measure(t1.state, la!.id, R0, usage({ read: 95_000, write: 0, input: 5_000, output: 22_050 }), cfg).state
    s = fail(s, lb!.id, R0 + 2_000, 'api-error', cfg).state
    expect(s.backoffUntil).toBeGreaterThan(R0 + DUE)
    const t2 = tickAt(s, R0 + DUE, agents, cfg)
    const forA = t2.logs.filter(l => l.helper === 'helper-a')
    expect(forA.map(l => [l.event, l.reason])).toEqual([['stop', 'exhausted']])
  })
  test('the back-off comes before a slot: a due ping with no slot during a back-off logs only a backoff skip', () => {
    const cfg = config({ maxInFlight: 1 })
    // a launches at L0 and holds the one slot; c is due at L0 + 10000.
    const agents = [helper('helper-a', T0), helper('helper-c', T0 + 10_000)]
    const t1 = tickAt(fresh(undefined, cfg), L0, agents, cfg)
    expect(t1.launches.map(l => l.helperId)).toEqual(['helper-a'])
    // a hand-built back-off: no failure can start one while the slot stays taken
    const s: CoreState = { ...t1.state, backoffMs: 30_000, backoffUntil: L0 + 30_000 }
    const t2 = tickAt(s, L0 + 10_000, agents, cfg)
    expect(t2.launches).toEqual([])
    expect(t2.logs.map(l => [l.event, l.helper, l.reason])).toEqual([['skip', 'helper-c', 'backoff']])
  })
})

describe('Edge cases: pings and helpers', () => {
  test('a helper has at most one ping in flight, a superseded one included', () => {
    const cfg = config({ deadlineMs: 600_000 })
    const a = launchOne(fresh(undefined, cfg), L0, A, cfg)
    const T1 = L0 + 3_000
    const B = [helper('helper-a', T1)]
    const t1 = tickAt(a.state, L0 + 5_000, B, cfg)
    expect(t1.state.helpers['helper-a']?.gen).toBe(T1)
    // the new generation is due, and the superseded ping still runs
    const t2 = tickAt(t1.state, T1 + DUE, B, cfg)
    expect(t2.launches).toEqual([])
    expect(t2.logs).toEqual([])
    // once it has its result, the new generation gets its ping
    const m = pingSettled(t2.state, { id: a.id, result: { ran: true, usage: UNCACHED }, requestAt: L0 + 6_000, at: T1 + DUE + 1_000, config: cfg })
    const t3 = tickAt(m.state, T1 + DUE + 5_000, B, cfg)
    expect(t3.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('a ping whose helper left the list runs on; its result changes no helper state, and calibration learns from it', () => {
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 5_000, [])
    expect(t.state.helpers['helper-a']).toBeUndefined()
    expect(lines(t.logs, 'ping')).toEqual([])
    expect(Object.keys(t.state.pings)).toHaveLength(1)
    const f = measure(t.state, a.id, L0 + 6_000, REWRITTEN)
    expect(f.state.helpers).toEqual({})
    expect(f.state.calibration.delays).toEqual([6_000])
    const line = one(lines(f.logs, 'ping'))
    expect(line.helper).toBe('helper-a')
    expect(line.outcome).toBe('rewritten')
    expect(lines(f.logs, 'stop')).toEqual([])
  })
  test('a ping whose helper ended still fails at its deadline, and the back-off learns from it', () => {
    const a = launchOne(fresh(), L0, A)
    const t1 = tickAt(a.state, L0 + 5_000, [helper('helper-a', T0, { status: 'completed' })])
    expect(t1.state.helpers['helper-a']).toBeUndefined()
    const t2 = tickAt(t1.state, L0 + 65_000, [])
    expect(one(lines(t2.logs, 'ping', 'deadline')).helper).toBe('helper-a')
    expect(t2.state.backoffMs).toBe(30_000)
    expect(t2.state.helpers).toEqual({})
  })
  test('a helper with a ping in flight is not checked for cold until the ping ends', () => {
    const a = launchOne(fresh(), T0 + LATEST, A)
    const t1 = tickAt(a.state, T0 + LATEST + 5_000, A)
    expect(t1.logs).toEqual([])
    expect(t1.state.helpers['helper-a']?.mark).toBeUndefined()
    const m = measure(t1.state, a.id, T0 + LATEST + 6_000, UNCACHED)
    const t2 = tickAt(m.state, T0 + LATEST + 10_000, A)
    expect(one(lines(t2.logs, 'stop', 'cold')).helper).toBe('helper-a')
  })
  test('warmCount does not count a row that shows a generation no tick has seen yet', () => {
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    expect(warmCount(r.state, { now: R0 + 3_000, agents: [helper('helper-a', R0 + 2_500)], config: config() })).toBe(0)
  })
  test('warmCount does not count a pending row', () => {
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    expect(warmCount(r.state, { now: R0 + 3_000, agents: [helper('helper-a', T0, { status: 'pending' })], config: config() })).toBe(0)
    expect(warmCount(r.state, { now: R0 + 3_000, agents: [helper('helper-a', T0, { status: 'waiting' })], config: config() })).toBe(1)
  })
  test("a ping line's pending tool is the helper's tool call when the ping launched, kept in PingState.pendingTool", () => {
    const pendingTool = { name: 'Bash', timeoutMs: 120_000, background: false }
    const a = launchOne(fresh(), L0, [helper('helper-a', T0, { pendingTool })])
    expect(a.state.pings[a.id]?.pendingTool).toEqual(pendingTool)
    // the tool call has ended by the time the result comes in: the line keeps the one at launch
    const t = tickAt(a.state, L0 + 5_000, A)
    const line = one(lines(measure(t.state, a.id, L0 + 6_000, REUSED).logs, 'ping'))
    expect(line.pendingTool).toBe('Bash')
    expect(line.pendingTimeoutMs).toBe(120_000)
    expect(line.pendingBackground).toBe(false)
  })
  test("a failed ping line carries the pending tool of the ping's launch", () => {
    const pendingTool = { name: 'TaskOutput', background: true }
    const a = launchOne(fresh(), L0, [helper('helper-a', T0, { pendingTool })])
    const line: LogRecord = one(fail(a.state, a.id, L0).logs)
    expect(line.pendingTool).toBe('TaskOutput')
    expect('pendingTimeoutMs' in line).toBe(false)
    expect(line.pendingBackground).toBe(true)
  })
})

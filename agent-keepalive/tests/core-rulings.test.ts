// docs/design.md, "Edge cases": one test for each ruling the core owns that
// the other core tests do not pin, and the facts a superseded ping still shows
// about its helper ("Generations"). the rulings of "The wiring" are not the
// core's.
import { describe, expect, test } from 'claude-code/testing'
import { classify, launchFailed, launched, pingEnded, stepFinished, stepStarted, warmCount, weightedCost } from '../hooks/core'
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
  copy,
  end,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  near,
  one,
  pingRow,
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
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, REUSED)
    expect(one(lines(m.logs, 'ping')).latenessMs).toBe(0)
  })
  test('a lateness above jumpMs is no sample, but a ping launched on that tick carries it as latenessMs', () => {
    // the ticks are 170000 apart: lateness 165000, a clock jump
    const t1 = tickAt(fresh(), T0 + 100_000, A)
    const a = launchOne(t1.state, L0, A, 'ping-1')
    expect(a.state.calibration.lateness).toEqual([])
    const m = measure(a.state, 'ping-1', R0, REUSED)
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
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', L0 + 26_000, REUSED)
    expect(m.state.calibration.lateness).toEqual([])
    expect(m.state.calibration.pingAfterMs).toBe(264_000)
    expect(one(lines(m.logs, 'calibrate')).reason).toBe('delay')
  })
  test('one first step with a delay sample and a confirmed miss: the delay rule first, then the miss, each with its own line', () => {
    // delay 26000: bound 264000, so 270000 -> 264000; then the miss: 264000 - 15000 = 249000.
    // the miss first would give 255000, and the delay rule would then change nothing.
    const a = launchOne(fresh(calibration({ lateness: [0] })), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', T0 + 296_000, REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(249_000)
    expect(lines(m.logs, 'calibrate').map(l => [l.reason, l.fromMs, l.pingAfterMs])).toEqual([
      ['delay', 270_000, 264_000],
      ['miss', 264_000, 249_000],
    ])
  })
  test('a rule that changes nothing logs no line: a confirmed miss at pingAfterMinMs', () => {
    const a = launchOne(fresh(calibration({ pingAfterMs: 150_000, lateness: [0] })), T0 + LATEST, A, 'ping-1')
    const m = measure(a.state, 'ping-1', T0 + 296_000, REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(150_000)
    expect(lines(m.logs, 'calibrate')).toEqual([])
    // it is still a confirmed miss: the base moves, and nothing is suspended
    expect(m.state.helpers['helper-a']?.base).toBe(T0 + 296_000)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test('a ping is past its deadline at exactly launchAt + deadlineMs', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    expect(tickAt(a.state, L0 + 59_999, A).stops).toEqual([])
    expect(tickAt(a.state, L0 + 60_000, A).stops).toEqual(['ping-1'])
  })
  test('a tick in which several deadlines failed starts the back-off once', () => {
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, agents)
    let s = t1.state
    t1.launches.forEach((l, i) => {
      s = launched(s, { key: l.key, pingId: `ping-${i + 1}`, at: L0, config: config() }).state
    })
    const t2 = tickAt(s, L0 + 65_000, agents)
    expect(lines(t2.logs, 'ping', 'deadline')).toHaveLength(3)
    expect(t2.state.backoffMs).toBe(30_000)
    expect(t2.state.backoffUntil).toBe(L0 + 95_000)
  })
  test('a tick in which several deadlines failed doubles a running back-off once', () => {
    const cfg = config({ maxInFlight: 4 })
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0), helper('helper-d', T0)]
    const t1 = tickAt(fresh(undefined, cfg), L0, agents, cfg)
    expect(t1.launches).toHaveLength(4)
    const [la, lb, lc, ld] = t1.launches
    let s = launchFailed(t1.state, { key: ld!.key, reason: 'launch-error', at: L0, config: cfg }).state
    expect(s.backoffMs).toBe(30_000)
    s = launched(s, { key: la!.key, pingId: 'ping-a', at: L0, config: cfg }).state
    s = launched(s, { key: lb!.key, pingId: 'ping-b', at: L0, config: cfg }).state
    s = launched(s, { key: lc!.key, pingId: 'ping-c', at: L0, config: cfg }).state
    const t2 = tickAt(s, L0 + 65_000, agents, cfg)
    expect(lines(t2.logs, 'ping', 'deadline')).toHaveLength(3)
    expect(t2.state.backoffMs).toBe(60_000)
    expect(t2.state.backoffUntil).toBe(L0 + 125_000)
  })
  test('a reused ping clears backoffUntil as well as backoffMs: a due ping launches inside the old window', () => {
    const cfg = config()
    // a, b and c launch at L0. a's launch fails: a back-off until L0 + 30000. b's ping reuses the prefix.
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t1 = tickAt(fresh(), L0, agents, cfg)
    const [la, lb] = t1.launches
    let s = launchFailed(t1.state, { key: la!.key, reason: 'launch-error', at: L0, config: cfg }).state
    expect(s.backoffUntil).toBe(L0 + 30_000)
    s = launched(s, { key: lb!.key, pingId: 'ping-b', at: L0, config: cfg }).state
    s = measure(s, 'ping-b', R0, REUSED, cfg).state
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
  test('a write split only in part: ephemeral_1h alone, the rest at 1.25', () => {
    // 100 * 2 + 300 * 1.25
    near(weightedCost(usage({ read: 0, write: 400, input: 0, w1h: 100 })), 575)
  })
  test('a write split only in part: ephemeral_5m alone, the rest at 1.25', () => {
    // 100 * 1.25 + 300 * 1.25
    near(weightedCost(usage({ read: 0, write: 400, input: 0, w5m: 100 })), 500)
  })
  test('a write split only in part: both parts given, and the rest at 1.25', () => {
    // 100 * 1.25 + 100 * 2 + 200 * 1.25
    near(weightedCost(usage({ read: 0, write: 400, input: 0, w5m: 100, w1h: 100 })), 575)
  })
  test('a ping line carries write5m and write1h only when the usage gives them', () => {
    const a1 = launchOne(fresh(), L0, A, 'ping-1')
    const unsplit = one(lines(measure(a1.state, 'ping-1', R0, REUSED).logs, 'ping'))
    expect('write5m' in unsplit).toBe(false)
    expect('write1h' in unsplit).toBe(false)
    const a2 = launchOne(fresh(), L0, A, 'ping-1')
    const u = usage({ read: 99_000, write: 400, input: 600, output: 10, w1h: 400 })
    const half = one(lines(measure(a2.state, 'ping-1', R0, u).logs, 'ping'))
    expect('write5m' in half).toBe(false)
    expect(half.write1h).toBe(400)
  })
  test('a first step with null usage is a first-step result: measured, unknown, and no ended-early follows', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, null)
    expect(m.state.pings[a.key]?.measured).toBe(true)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('unknown')
    const e = end(m.state, 'ping-1', R0 + 2_000, config(), 'failed')
    expect(e.logs).toEqual([])
    expect(e.state.backoffMs).toBe(0)
  })
  test('a first step with null usage stopped at its deadline logs no failed line', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const m = measure(a.state, 'ping-1', R0, null)
    const t = tickAt(m.state, L0 + 65_000, A)
    expect(t.stops).toEqual(['ping-1'])
    expect(lines(t.logs, 'ping')).toEqual([])
    expect(t.state.backoffMs).toBe(0)
  })
  test('stepFinished at an index above 0 changes nothing', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const s = stepStarted(a.state, { pingId: 'ping-1', index: 0, at: R0 }).state
    const before = copy(s)
    const f = stepFinished(s, { pingId: 'ping-1', index: 2, at: R0 + 1_000, usage: REWRITTEN, serverToolUses: 1, config: config() })
    expect(f.state).toEqual(before)
    expect(f.logs).toEqual([])
  })
  test('stepStarted for a ping the core does not know answers by the index alone and changes nothing', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const before = copy(a.state)
    const s0 = stepStarted(a.state, { pingId: 'ping-404', index: 0, at: R0 })
    expect(s0.answer).toBe('pass')
    expect(s0.state).toEqual(before)
    const s3 = stepStarted(a.state, { pingId: 'ping-404', index: 3, at: R0 })
    expect(s3.answer).toBe('end')
    expect(s3.state).toEqual(before)
  })
  test("a ping line's spent includes that ping's own cost", () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    near(one(lines(r.logs, 'ping')).spent, 6_000)
    const a = launchOne(r.state, R0 + DUE, A, 'ping-2')
    const m = measure(a.state, 'ping-2', R0 + DUE + 1_000, UNCACHED)
    near(one(lines(m.logs, 'ping')).spent, 106_050)
  })
  test("a superseded ping's line carries its own generation as gen", () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const T1 = L0 + 3_000
    const t = tickAt(a.state, L0 + 5_000, [helper('helper-a', T1)])
    const line = one(lines(measure(t.state, 'ping-1', L0 + 6_000, REUSED).logs, 'ping'))
    expect(line.superseded).toBe(true)
    expect(line.gen).toBe(T0)
  })
  test('a deadline failure does not count toward maxLaunchFailures', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 65_000, A)
    expect(one(lines(t.logs, 'ping')).reason).toBe('deadline')
    expect(t.state.helpers['helper-a']?.launchFailures).toBe(0)
  })
  test('an ended-early failure does not count toward maxLaunchFailures', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const e = end(a.state, 'ping-1', L0 + 5_000, config(), 'failed')
    expect(one(lines(e.logs, 'ping')).reason).toBe('ended-early')
    expect(e.state.helpers['helper-a']?.launchFailures).toBe(0)
  })
})

describe('Edge cases: the order of the checks for a due ping', () => {
  test('the give-up point comes before the back-off: an exhausted stop, and no backoff skip', () => {
    // a's first ping reuses a prefix of 100000 and costs 120000, the give-up point.
    // then b's launch fails, and starts a back-off that runs past a's next due time.
    const cfg = config({ backoffBaseMs: 400_000 })
    const agents = [helper('helper-a', T0), helper('helper-b', T0)]
    const t1 = tickAt(fresh(undefined, cfg), L0, agents, cfg)
    const [la, lb] = t1.launches
    let s = launched(t1.state, { key: la!.key, pingId: 'ping-1', at: L0, config: cfg }).state
    s = measure(s, 'ping-1', R0, usage({ read: 95_000, write: 0, input: 5_000, output: 22_050 }), cfg).state
    s = end(s, 'ping-1', R0 + 2_000, cfg).state
    s = launchFailed(s, { key: lb!.key, reason: 'launch-error', at: R0 + 2_000, config: cfg }).state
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
    const a = launchOne(fresh(undefined, cfg), L0, A, 'ping-1', cfg)
    const T1 = L0 + 3_000
    const B = [helper('helper-a', T1)]
    const t1 = tickAt(a.state, L0 + 5_000, B, cfg)
    expect(t1.state.helpers['helper-a']?.gen).toBe(T1)
    // the superseded ping has its result, and has not ended
    const m = measure(t1.state, 'ping-1', L0 + 6_000, UNCACHED, cfg)
    // the new generation is due, and the superseded ping still runs
    const t2 = tickAt(m.state, T1 + DUE, B, cfg)
    expect(t2.launches).toEqual([])
    expect(t2.logs).toEqual([])
    // once it ends, the new generation gets its ping
    const e = end(t2.state, 'ping-1', T1 + DUE + 1_000, cfg)
    const t3 = tickAt(e.state, T1 + DUE + 5_000, B, cfg)
    expect(t3.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test('a ping whose helper left the list runs on; its result changes no helper state, and calibration learns from it', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 5_000, [])
    expect(t.state.helpers['helper-a']).toBeUndefined()
    expect(t.stops).toEqual([])
    expect(Object.keys(t.state.pings)).toHaveLength(1)
    const s = stepStarted(t.state, { pingId: 'ping-1', index: 0, at: L0 + 6_000 })
    const f = stepFinished(s.state, { pingId: 'ping-1', index: 0, at: L0 + 7_000, usage: REWRITTEN, serverToolUses: 1, config: config() })
    expect(f.state.helpers).toEqual({})
    expect(f.state.calibration.delays).toEqual([6_000])
    const line = one(lines(f.logs, 'ping'))
    expect(line.helper).toBe('helper-a')
    expect(line.outcome).toBe('rewritten')
    expect(lines(f.logs, 'stop')).toEqual([])
  })
  test('a ping whose helper ended still fails at its deadline, and the back-off learns from it', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t1 = tickAt(a.state, L0 + 5_000, [helper('helper-a', T0, { status: 'completed' })])
    expect(t1.state.helpers['helper-a']).toBeUndefined()
    const t2 = tickAt(t1.state, L0 + 65_000, [])
    expect(t2.stops).toEqual(['ping-1'])
    expect(one(lines(t2.logs, 'ping', 'deadline')).helper).toBe('helper-a')
    expect(t2.state.backoffMs).toBe(30_000)
    expect(t2.state.helpers).toEqual({})
  })
  test('a helper with a ping in flight is not checked for cold until the ping ends', () => {
    const a = launchOne(fresh(), T0 + LATEST, A, 'ping-1')
    const t1 = tickAt(a.state, T0 + LATEST + 5_000, A)
    expect(t1.logs).toEqual([])
    expect(t1.state.helpers['helper-a']?.mark).toBeUndefined()
    const m = measure(t1.state, 'ping-1', T0 + LATEST + 6_000, UNCACHED)
    const e = end(m.state, 'ping-1', T0 + LATEST + 8_000)
    const t2 = tickAt(e.state, T0 + LATEST + 10_000, A)
    expect(one(lines(t2.logs, 'stop', 'cold')).helper).toBe('helper-a')
  })
  test('a ping past its deadline before launched gave its id: a failed deadline line with no ping field, not in stops; its later events change nothing', () => {
    const t1 = tickAt(fresh(), L0, A)
    const key = one(t1.launches).key
    const t2 = tickAt(t1.state, L0 + 65_000, A)
    expect(t2.stops).toEqual([])
    expect(t2.state.pings).toEqual({})
    const line = one(lines(t2.logs, 'ping'))
    expect(line.outcome).toBe('failed')
    expect(line.reason).toBe('deadline')
    expect('ping' in line).toBe(false)
    expect(t2.state.backoffMs).toBe(30_000)
    const before = copy(t2.state)
    const l = launched(t2.state, { key, pingId: 'ping-1', at: L0 + 66_000, config: config() })
    expect(l.state).toEqual(before)
    expect(l.logs).toEqual([])
    const f = launchFailed(t2.state, { key, reason: 'launch-error', at: L0 + 66_000, config: config() })
    expect(f.state).toEqual(before)
    expect(f.logs).toEqual([])
    const e = pingEnded(l.state, { pingId: 'ping-1', status: 'completed', at: L0 + 67_000, config: config() })
    expect(e.state).toEqual(before)
    expect(e.logs).toEqual([])
  })
  test('depth: a helper whose parent is not in the list has depth 2', () => {
    const row = helper('helper-a', T0, { parentId: 'agent-gone' })
    const at2 = tickAt(fresh(), T0 + DUE, [row], config(), 2)
    expect(at2.launches).toEqual([])
    expect(one(lines(at2.logs, 'stop', 'depth')).helper).toBe('helper-a')
    const at3 = tickAt(fresh(), T0 + DUE, [row], config(), 3)
    expect(at3.launches.map(l => l.helperId)).toEqual(['helper-a'])
  })
  test("warmCount counts a row whose lastRequest.at is one of its own pings' request starts", () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    const count = (state: CoreState, now: number, at: number) =>
      warmCount(state, { now, agents: [helper('helper-a', at), pingRow('ping-9', 'helper-a', null)], config: config() })
    // the ping that reused the prefix, reported as the helper's request
    expect(count(r.state, R0 + 3_000, R0)).toBe(1)
    // a second ping in flight, its request reported as the helper's
    const a = launchOne(r.state, R0 + DUE, A, 'ping-2')
    const s = stepStarted(a.state, { pingId: 'ping-2', index: 0, at: R0 + DUE + 1_000 }).state
    expect(count(s, R0 + DUE + 2_000, R0 + DUE + 1_000)).toBe(1)
  })
  test('warmCount counts a row that shows its ping row request, as the generation rule does', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    const X = R0 + 2_500
    const agents = [helper('helper-a', X), pingRow('ping-7', 'helper-a', X)]
    expect(warmCount(r.state, { now: R0 + 3_000, agents, config: config() })).toBe(1)
  })
  test('warmCount does not count a row that shows a generation no tick has seen yet', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(warmCount(r.state, { now: R0 + 3_000, agents: [helper('helper-a', R0 + 2_500)], config: config() })).toBe(0)
  })
  test('warmCount does not count a pending row', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(warmCount(r.state, { now: R0 + 3_000, agents: [helper('helper-a', T0, { status: 'pending' })], config: config() })).toBe(0)
    expect(warmCount(r.state, { now: R0 + 3_000, agents: [helper('helper-a', T0, { status: 'waiting' })], config: config() })).toBe(1)
  })
  test("a ping line's pending tool is the helper's tool call when the ping launched, kept in PingState.pendingTool", () => {
    const pendingTool = { name: 'Bash', timeoutMs: 120_000, background: false }
    const a = launchOne(fresh(), L0, [helper('helper-a', T0, { pendingTool })], 'ping-1')
    expect(a.state.pings[a.key]?.pendingTool).toEqual(pendingTool)
    // the tool call has ended by the time the result comes in: the line keeps the one at launch
    const t = tickAt(a.state, L0 + 5_000, A)
    const line = one(lines(measure(t.state, 'ping-1', L0 + 6_000, REUSED).logs, 'ping'))
    expect(line.pendingTool).toBe('Bash')
    expect(line.pendingTimeoutMs).toBe(120_000)
    expect(line.pendingBackground).toBe(false)
  })
  test("a failed launch line carries the pending tool of the ping's launch", () => {
    const pendingTool = { name: 'TaskOutput', background: true }
    const cfg = config()
    const t = tickAt(fresh(), L0, [helper('helper-a', T0, { pendingTool })], cfg)
    const f = launchFailed(t.state, { key: one(t.launches).key, reason: 'launch-denied', at: L0, config: cfg })
    const line: LogRecord = one(f.logs)
    expect(line.pendingTool).toBe('TaskOutput')
    expect('pendingTimeoutMs' in line).toBe(false)
    expect(line.pendingBackground).toBe(true)
  })
})

describe('Generations: the facts a superseded ping shows about its helper still count', () => {
  const T1 = L0 + 3_000

  test("a superseded ping's launch failure counts toward maxLaunchFailures", () => {
    const cfg = config()
    const t1 = tickAt(fresh(), L0, A, cfg)
    const t2 = tickAt(t1.state, L0 + 5_000, [helper('helper-a', T1)], cfg)
    const f = launchFailed(t2.state, { key: one(t1.launches).key, reason: 'launch-error', at: L0 + 6_000, config: cfg })
    expect(one(f.logs).superseded).toBe(true)
    expect(f.state.helpers['helper-a']?.gen).toBe(T1)
    expect(f.state.helpers['helper-a']?.launchFailures).toBe(1)
  })
  test("a superseded ping's server-side tool marks the helper server-tools", () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const t = tickAt(a.state, L0 + 5_000, [helper('helper-a', T1)])
    const s = stepStarted(t.state, { pingId: 'ping-1', index: 0, at: L0 + 6_000 })
    const f = stepFinished(s.state, { pingId: 'ping-1', index: 0, at: L0 + 7_000, usage: REUSED, serverToolUses: 1, config: config() })
    expect(one(lines(f.logs, 'ping')).superseded).toBe(true)
    expect(f.state.helpers['helper-a']?.permanent).toBe('server-tools')
    expect(f.state.helpers['helper-a']?.warm).toBe(false)
  })
})

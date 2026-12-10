// docs/design.md, "Calibration": the delay rule with tickMs and the worst
// lateness, lateness samples and the clock-jump cut-off, the samples window,
// never later and never below pingAfterMinMs, the confirmed miss, and the
// calibrate lines.
import { describe, expect, test } from 'claude-code/testing'
import type { Calibration, Config } from '../hooks/core'
import {
  DUE,
  LATEST,
  REUSED,
  REWRITTEN,
  SESSION,
  T0,
  calibration,
  config,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  one,
  tickAt,
} from './core-fixtures'

/** one ping of helper-a (gen T0) launched at `launchAt`, its first step at `launchAt + delay` */
function delayed(cal: Calibration, launchAt: number, delay: number, cfg: Config = config(), u = REUSED) {
  const a = launchOne(fresh(cal, cfg), launchAt, [helper('helper-a', T0)], 'ping-1', cfg)
  return measure(a.state, 'ping-1', launchAt + delay, u, cfg)
}

describe('Calibration: delay samples', () => {
  test("a ping's delay (first-step time minus launch time) is recorded when its first step's result comes in", () => {
    const m = delayed(calibration(), T0 + DUE, 2_000)
    expect(m.state.calibration.delays).toEqual([2_000])
  })
  test('a delay that leaves the bound above the ping time moves nothing and logs nothing', () => {
    // bound = 300000 - 5000 - 2000 - 5000 - 0 = 288000
    const m = delayed(calibration({ lateness: [0] }), T0 + DUE, 2_000)
    expect(m.state.calibration.pingAfterMs).toBe(270_000)
    expect(lines(m.logs, 'calibrate')).toEqual([])
  })
  test('a delay that brings the bound below the ping time moves it to the bound, with a calibrate line', () => {
    // bound = 300000 - 5000 - 30000 - 5000 - 0 = 260000
    const m = delayed(calibration({ lateness: [0] }), T0 + DUE, 30_000)
    expect(m.state.calibration.pingAfterMs).toBe(260_000)
    const line = one(lines(m.logs, 'calibrate'))
    expect(line.reason).toBe('delay')
    expect(line.fromMs).toBe(270_000)
    expect(line.pingAfterMs).toBe(260_000)
  })
  test('the bound subtracts tickMs', () => {
    // bound = 300000 - 5000 - 30000 - 10000 - 0 = 255000
    const cfg = config({ tickMs: 10_000 })
    const m = delayed(calibration({ lateness: [0] }), T0 + DUE, 30_000, cfg)
    expect(m.state.calibration.pingAfterMs).toBe(255_000)
  })
  test('the bound subtracts the worst recent lateness', () => {
    // bound = 300000 - 5000 - 20000 - 5000 - 8000 = 262000
    const m = delayed(calibration({ lateness: [0, 8_000, 2_000] }), T0 + DUE, 20_000)
    expect(m.state.calibration.pingAfterMs).toBe(262_000)
  })
  test('the bound uses the worst recent delay, not the newest', () => {
    // a recorded delay of 25000; latest = T0 + 270000. bound = 300000 - 5000 - 25000 - 5000 - 0 = 265000
    const m = delayed(calibration({ delays: [25_000], lateness: [0] }), T0 + DUE, 1_000)
    expect(m.state.calibration.delays).toEqual([25_000, 1_000])
    expect(m.state.calibration.pingAfterMs).toBe(265_000)
  })
  test('the ping time never moves later', () => {
    const m = delayed(calibration({ pingAfterMs: 200_000, lateness: [0] }), T0 + 200_000, 1_000)
    expect(m.state.calibration.pingAfterMs).toBe(200_000)
    expect(lines(m.logs, 'calibrate')).toEqual([])
  })
  test('the ping time never moves below pingAfterMinMs', () => {
    // bound 260000, below a pingAfterMinMs of 265000
    const cfg = config({ pingAfterMinMs: 265_000 })
    const m = delayed(calibration({ lateness: [0] }), T0 + DUE, 30_000, cfg)
    expect(m.state.calibration.pingAfterMs).toBe(265_000)
    const line = one(lines(m.logs, 'calibrate'))
    expect(line.fromMs).toBe(270_000)
    expect(line.pingAfterMs).toBe(265_000)
  })
  test('the last `samples` delays are kept, oldest first', () => {
    const seeded = Array.from({ length: 20 }, (_, i) => (i + 1) * 1_000) // 1000 .. 20000
    const m = delayed(calibration({ delays: seeded, lateness: [0] }), T0 + DUE, 500)
    expect(m.state.calibration.delays).toEqual([...seeded.slice(1), 500])
  })
  test('the window follows the config samples', () => {
    const cfg = config({ samples: 3 })
    const m = delayed(calibration({ delays: [1_000, 2_000, 3_000], lateness: [0] }), T0 + DUE, 500, cfg)
    expect(m.state.calibration.delays).toEqual([2_000, 3_000, 500])
  })
})

describe('Calibration: lateness samples', () => {
  test('the first tick records no lateness', () => {
    const t = tickAt(fresh(), T0, [])
    expect(t.state.calibration.lateness).toEqual([])
  })
  test("a tick's lateness is how much later than tickMs after the previous tick it ran", () => {
    const t1 = tickAt(fresh(), T0, [])
    const t2 = tickAt(t1.state, T0 + 7_000, [])
    expect(t2.state.calibration.lateness).toEqual([2_000])
  })
  test('a lateness of exactly jumpMs is recorded', () => {
    const cal = calibration({ delays: [10_000] })
    const t1 = tickAt(fresh(cal), T0, [])
    const t2 = tickAt(t1.state, T0 + 5_000 + 30_000, [])
    expect(t2.state.calibration.lateness).toEqual([30_000])
  })
  test('a lateness above jumpMs is a clock jump, and is not recorded', () => {
    const cal = calibration({ delays: [10_000] })
    const t1 = tickAt(fresh(cal), T0, [])
    const t2 = tickAt(t1.state, T0 + 5_000 + 30_001, [])
    expect(t2.state.calibration.lateness).toEqual([])
    expect(t2.state.calibration.pingAfterMs).toBe(270_000)
    expect(t2.logs).toEqual([])
  })
  test('a clock jump does not stop the next tick from measuring against it', () => {
    const t1 = tickAt(fresh(), T0, [])
    const t2 = tickAt(t1.state, T0 + 600_000, [])
    const t3 = tickAt(t2.state, T0 + 606_000, [])
    expect(t3.state.calibration.lateness).toEqual([1_000])
  })
  test('the last `samples` latenesses are kept, oldest first', () => {
    const seeded = Array.from({ length: 20 }, (_, i) => (i + 1) * 100) // 100 .. 2000
    const t1 = tickAt(fresh(calibration({ delays: [10_000], lateness: seeded })), T0, [])
    const t2 = tickAt(t1.state, T0 + 5_300, [])
    expect(t2.state.calibration.lateness).toEqual([...seeded.slice(1), 300])
  })
  test('a lateness sample can move the ping time, with a calibrate line (reason delay)', () => {
    // a measured delay of 10000; lateness 15000: bound = 300000 - 5000 - 10000 - 5000 - 15000 = 265000
    const t1 = tickAt(fresh(calibration({ delays: [10_000] })), T0, [])
    const t2 = tickAt(t1.state, T0 + 20_000, [])
    expect(t2.state.calibration.pingAfterMs).toBe(265_000)
    const line = one(lines(t2.logs, 'calibrate'))
    expect(line).toMatchObject({ v: 1, at: T0 + 20_000, event: 'calibrate', session: SESSION, reason: 'delay', fromMs: 270_000, pingAfterMs: 265_000 })
  })
  test('a lateness that leaves the bound equal to the ping time moves nothing', () => {
    // lateness 10000: bound = 300000 - 5000 - 10000 - 5000 - 10000 = 270000, and pingAfterMs is not above it
    const t1 = tickAt(fresh(calibration({ delays: [10_000] })), T0, [])
    const t2 = tickAt(t1.state, T0 + 15_000, [])
    expect(t2.state.calibration.lateness).toEqual([10_000])
    expect(t2.state.calibration.pingAfterMs).toBe(270_000)
    expect(t2.logs).toEqual([])
  })
})

describe('Calibration: the confirmed miss', () => {
  // a measured delay of 10000 and no lateness: latest = base + 285000, and a
  // first step 11000 after launch leaves the delay bound at 279000 (no delay move).
  const cal = calibration({ delays: [10_000], lateness: [0] })

  test('a rewritten ping whose first step is later than base + ttlMs - lateToleranceMs moves the ping time earlier by missStepMs', () => {
    const m = delayed(cal, T0 + LATEST, 11_000, config(), REWRITTEN) // first step at T0 + 296000
    expect(m.state.calibration.pingAfterMs).toBe(255_000)
    const line = one(lines(m.logs, 'calibrate'))
    expect(line).toMatchObject({ v: 1, event: 'calibrate', session: SESSION, reason: 'miss', fromMs: 270_000, pingAfterMs: 255_000 })
  })
  test('a confirmed miss moves the base to its first-step time, with no suspension', () => {
    const m = delayed(cal, T0 + LATEST, 11_000, config(), REWRITTEN)
    expect(m.state.helpers['helper-a']?.base).toBe(T0 + 296_000)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(lines(m.logs, 'stop')).toEqual([])
  })
  test('a rewritten ping with its first step exactly at base + ttlMs - lateToleranceMs is not late: suspended, no timing move', () => {
    const m = delayed(cal, T0 + LATEST, 10_000, config(), REWRITTEN) // first step at T0 + 295000
    expect(m.state.calibration.pingAfterMs).toBe(270_000)
    expect(lines(m.logs, 'calibrate')).toEqual([])
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
    expect(one(lines(m.logs, 'stop', 'suspended')).helper).toBe('helper-a')
  })
  test('a reused ping that is late is not a miss', () => {
    const m = delayed(cal, T0 + LATEST, 11_000, config(), REUSED)
    expect(m.state.calibration.pingAfterMs).toBe(270_000)
    expect(lines(m.logs, 'calibrate')).toEqual([])
  })
  test('a miss never moves the ping time below pingAfterMinMs', () => {
    const m = delayed(calibration({ pingAfterMs: 160_000, delays: [10_000], lateness: [0] }), T0 + LATEST, 11_000, config(), REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(150_000)
    const line = one(lines(m.logs, 'calibrate', 'miss'))
    expect(line.fromMs).toBe(160_000)
    expect(line.pingAfterMs).toBe(150_000)
  })
  test('missStepMs comes from the config', () => {
    const m = delayed(cal, T0 + LATEST, 11_000, config({ missStepMs: 20_000 }), REWRITTEN)
    expect(m.state.calibration.pingAfterMs).toBe(250_000)
  })
  test('a calibrate line names no helper', () => {
    const m = delayed(cal, T0 + LATEST, 11_000, config(), REWRITTEN)
    const line = one(lines(m.logs, 'calibrate'))
    expect(line.helper).toBeUndefined()
    expect(line.gen).toBeUndefined()
    expect(line.model).toBeUndefined()
    expect(line.ttl).toBeUndefined()
  })
})

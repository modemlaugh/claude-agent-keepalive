// docs/design.md, "A ping's outcome" and Calibration, "Unshared agent types":
// the outcome, the large write and the line under which a rewritten ping
// counts as reading nothing compare integer counts. Each count below is a
// safe integer, but a sum or product of them passes 2^53, where a number
// rounds: the comparisons must still follow the integers.
import { describe, expect, test } from 'claude-code/testing'
import { classify } from '../hooks/core'
import type { Usage } from '../hooks/core'
import { T0, DUE, fresh, helper, lines, tickAt, usage, wholePing } from './core-fixtures'

const row = (gen: number) => ({ ...helper('a', gen), type: 'restricted' })
const big = (read: number, write: number, input: number) => {
  for (const n of [read, write, input]) expect(Number.isSafeInteger(n)).toBe(true)
  return usage({ read, write, input })
}

describe('exact counts: the line under a tenth', () => {
  // 10 * R = 9007199254741000 and P = 9007199254741001: the read is under a tenth; the number sum P rounds to 10 * R
  const under = () => big(900_719_925_474_100, 8_106_479_329_266_901, 0)

  test('two in-time rewritten pings whose exact prefix passes 2^53 add two observations, and no third ping launches', () => {
    const second = T0 + 280_000
    const third = second + 285_000
    const a = wholePing(fresh(), T0 + DUE, [row(T0)], 'p', T0 + DUE + 1_000, under())
    expect(lines(a.logs, 'ping')[0]?.outcome).toBe('rewritten')
    expect(lines(a.logs, 'calibrate', 'miss')).toEqual([])
    const b = wholePing(a.state, second + DUE, [row(second)], 'q', second + DUE + 1_000, under())
    expect(lines(b.logs, 'ping')[0]?.outcome).toBe('rewritten')
    expect(lines(b.logs, 'calibrate', 'miss')).toEqual([])
    expect(b.state.calibration.unshared).toEqual([{
      project: '/projects/demo',
      type: 'restricted',
      seen: [{ id: 'p', at: T0 + DUE + 2_000, zero: true }, { id: 'q', at: second + DUE + 2_000, zero: true }],
    }])
    const marked = tickAt(b.state, second + DUE + 10_000, [row(second)])
    expect(marked.state.unsharedMarked).toEqual(['restricted'])
    expect(lines(marked.logs, 'calibrate', 'unshared')).toHaveLength(1)
    const last = tickAt(marked.state, third + DUE, [row(third)])
    expect(last.launches).toEqual([])
    expect(lines(last.logs, 'stop', 'unshared')).toHaveLength(1)
  })
})

describe('exact counts: the outcome', () => {
  test('a read just under nine tenths of an exact prefix past 2^53 is not reused', () => {
    // 10 * R = 81064793292669000 < 9 * P = 81064793292669009; the number products are equal
    expect(classify(big(8_106_479_329_266_900, 900_719_925_474_101, 0))).toBe('partly')
  })
  test('a write just under half of an exact prefix past 2^53 is partly, and adds no observation', () => {
    // 2 * W = 2^53 < P = 2^53 + 1; the number sum P rounds to 2^53
    const u = big(0, 2 ** 52, 2 ** 52 + 1)
    expect(classify(u)).toBe('partly')
    const r = wholePing(fresh(), T0 + DUE, [row(T0)], 'p', T0 + DUE + 1_000, u)
    expect(lines(r.logs, 'ping')[0]?.outcome).toBe('partly')
    expect(r.state.calibration.unshared ?? []).toEqual([])
  })
  test('nothing read or written is uncached at any size', () => {
    expect(classify(big(0, 0, Number.MAX_SAFE_INTEGER))).toBe('uncached')
    expect(classify(big(1, 0, Number.MAX_SAFE_INTEGER))).toBe('partly')
  })
  test('exactly nine tenths and exactly half of a prefix past 2^53 still count (controls)', () => {
    // R = 0.9 * P with P = 2^53 + 8, and W = 0.5 * P with P = 2^53 + 10, exactly
    expect(classify(big(8_106_479_329_266_900, 900_719_925_474_100, 0))).toBe('reused')
    expect(classify(big(0, 2 ** 52 + 5, 2 ** 52 + 5))).toBe('rewritten')
  })
})

describe('exact counts: the large write', () => {
  test('a write just under a tenth of an exact prefix past 2^53 does not suspend the generation', () => {
    // 10 * W = 9007199254741000 < P = 9007199254741001; the number sum P rounds to 10 * W
    const r = wholePing(fresh(), T0 + DUE, [row(T0)], 'p', T0 + DUE + 1_000, big(0, 900_719_925_474_100, 8_106_479_329_266_901))
    expect(lines(r.logs, 'ping')[0]?.outcome).toBe('partly')
    expect(lines(r.logs, 'stop', 'suspended')).toEqual([])
    expect(r.state.helpers.a?.mark).toBeUndefined()
  })
  test('a write of exactly a tenth of a prefix past 2^53 suspends it (control)', () => {
    const r = wholePing(fresh(), T0 + DUE, [row(T0)], 'p', T0 + DUE + 1_000, big(0, 900_719_925_474_100, 8_106_479_329_266_900))
    expect(lines(r.logs, 'ping')[0]?.outcome).toBe('partly')
    expect(lines(r.logs, 'stop', 'suspended')).toHaveLength(1)
  })
})

describe('exact counts: a count that is not a safe non-negative integer keeps the number form', () => {
  // the number form of each rule, as it stood before the exact comparison
  const numberOutcome = (r: number, w: number, i: number) => {
    const p = r + w + i
    if (r + w === 0) return 'uncached'
    if (r * 10 >= p * 9) return 'reused'
    if (w * 2 >= p) return 'rewritten'
    return 'partly'
  }
  const cases: [string, number, number, number][] = [
    ['a fraction read', 0.5, 99_999.5, 0],
    ['a fraction write', 0, 1_000.5, 0],
    ['a NaN read', Number.NaN, 100_000, 0],
    ['a NaN input', 0, 100_000, Number.NaN],
    ['a negative read', -1, 100_000, 0],
    ['a negative input', 5_000, 100_000, -50_000],
    ['an infinite read', Number.POSITIVE_INFINITY, 100_000, 0],
    ['an infinite write', 0, Number.POSITIVE_INFINITY, 0],
    ['an infinite input', 0, 100_000, Number.POSITIVE_INFINITY],
    ['an unsafe integer write', 0, 2 ** 60, 0],
  ]
  for (const [name, read, write, input] of cases) {
    test(`${name} does not throw and classifies as the number form does`, () => {
      const u: Usage = usage({ read, write, input })
      const outcome = numberOutcome(read, write, input)
      expect(classify(u)).toBe(outcome)
      const r = wholePing(fresh(), T0 + DUE, [row(T0)], 'p', T0 + DUE + 1_000, u)
      expect(lines(r.logs, 'ping')[0]?.outcome).toBe(outcome)
      const p = read + write + input
      const observed = outcome === 'reused' || (outcome === 'rewritten' && 10 * read < p)
      expect((r.state.calibration.unshared ?? []).length).toBe(observed ? 1 : 0)
      const suspended = (outcome === 'rewritten' || outcome === 'partly') && write * 10 >= p
      expect(lines(r.logs, 'stop', 'suspended')).toHaveLength(suspended ? 1 : 0)
    })
  }
})

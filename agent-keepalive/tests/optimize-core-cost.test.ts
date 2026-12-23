// docs/design.md, "The cost of each choice": each cell of the table and each
// branch of the ping rule, for the three read prices. costs are in fortieths
// of a weighted token: a five-minute write is 50, a one-hour write 80, and a
// read 1, 2 or 4.
import { describe, expect, test } from 'claude-code/testing'
import { costNow, costOf } from '../hooks/core/optimize'
import type { Choice, Run, Wait } from '../hooks/core/optimize'
import { req, run, wait } from './optimize-fixtures'

/** one model for each read price: 1, 2 and 4 fortieths */
const MODELS = ['claude-fable-5-2', 'claude-opus-5-6', 'claude-opus-4-1'] as const

type Second = { read: number; write: number; isLost: boolean; lost: number }
const KEPT: Second = { read: 90_000, write: 10_000, isLost: false, lost: 0 }
const LOST: Second = { read: 10_000, write: 90_000, isLost: true, lost: 90_000 }
/** more read than was in the cache */
const MORE: Second = { read: 150_000, write: 0, isLost: false, lost: 0 }

/** 100,000 tokens written, then a second request after a wait */
function twoRequests(model: string, second: Second, ms: number, before: Wait['before'], over: Partial<Run> = {}): Run {
  const { read, write, isLost, lost } = second
  return run({
    requests: [
      req({ model, ttl: before, write: 100_000 }),
      req({ model, read, write, wait: wait({ ms, before, isLost, lost }) }),
    ],
    ...over,
  })
}

/** a test for each read price. `ms` is one wait for all three, or one for each */
function each(
  name: string,
  choice: Choice,
  second: Second,
  ms: number | [number, number, number],
  before: Wait['before'],
  expected: [number, number, number],
  over: Partial<Run> = choice === 'pings' ? { kind: 'helper' } : {},
) {
  MODELS.forEach((model, i) => {
    const gap = typeof ms === 'number' ? ms : ms[i]!
    test(`${name}, with ${model}`, () => {
      expect(costOf(twoRequests(model, second, gap, before, over), choice)).toBe(expected[i]!)
    })
  })
}

describe('The cost at five minutes', () => {
  each('adds what a kept one-hour cache would have lost', '5m', KEPT, 600_000, '1h', [10_000_000, 10_000_000, 10_000_000])
  each('adds nothing for a kept wait on five minutes', '5m', KEPT, 600_000, '5m', [5_590_000, 5_680_000, 5_860_000])
  each('adds nothing for a lost wait', '5m', LOST, 600_000, '1h', [9_510_000, 9_520_000, 9_540_000])
  each('adds no more than was in the cache', '5m', MORE, 600_000, '1h', [10_050_000, 10_100_000, 10_200_000])
})

describe('The cost of a helper at five minutes without pings', () => {
  const of = (name: string, second: Second, before: Wait['before'], expected: [number, number, number]) =>
    each(name, '5m', second, 600_000, before, expected, { kind: 'helper' })
  of('writes a kept cache again', KEPT, '5m', [10_000_000, 10_000_000, 10_000_000])
  of('writes it again also after a one-hour request', KEPT, '1h', [10_000_000, 10_000_000, 10_000_000])
  of('adds nothing for a lost wait', LOST, '5m', [9_510_000, 9_520_000, 9_540_000])
  of('writes no more again than was in the cache', MORE, '5m', [10_050_000, 10_100_000, 10_200_000])
})

describe('The cost at one hour', () => {
  each('takes off a lost wait of ten minutes', '1h', LOST, 600_000, '5m', [8_100_000, 8_200_000, 8_400_000])
  each('takes off a lost wait 1 ms under 60 minutes', '1h', LOST, 3_599_999, '5m', [8_100_000, 8_200_000, 8_400_000])
  each('takes nothing off when the cache was a one-hour one', '1h', LOST, 600_000, '1h', [15_210_000, 15_220_000, 15_240_000])
  each('takes nothing off a lost wait of 60 minutes', '1h', LOST, 3_600_000, '5m', [15_210_000, 15_220_000, 15_240_000])
  each('adds the write of a kept wait of 60 minutes', '1h', KEPT, 3_600_000, '5m', [16_000_000, 16_000_000, 16_000_000])
  each('adds nothing for a kept wait under 60 minutes', '1h', KEPT, 3_599_999, '5m', [8_890_000, 8_980_000, 9_160_000])
  each('adds nothing for a kept wait of 60 minutes on one hour', '1h', KEPT, 3_600_000, '1h', [8_890_000, 8_980_000, 9_160_000])
  each('adds no more than was in the cache', '1h', MORE, 3_600_000, '5m', [16_050_000, 16_100_000, 16_200_000])
})

/** the longest waits with 49, 24 and 12 pings, the give-up points of the three prices */
const AT_POINT: [number, number, number] = [13_230_000, 6_480_000, 3_240_000]
/** one ping more */
const PAST: [number, number, number] = [13_500_000, 6_750_000, 3_510_000]

describe('The cost at five minutes with pings', () => {
  each('adds the pings of a kept wait', 'pings', KEPT, 600_000, '5m', [5_790_000, 6_080_000, 6_660_000])
  each('adds the pings and takes off the lost write', 'pings', LOST, 600_000, '5m', [5_300_000, 5_600_000, 6_200_000])
  each('takes nothing off a short lost wait on one hour', 'pings', LOST, 600_000, '1h', [9_710_000, 9_920_000, 10_340_000])
  // at read price 0.1 the 13 pings of an hour are past the give-up point
  each('takes off the lost write of a wait of 60 minutes on one hour', 'pings', LOST, 3_600_000, '1h', [6_400_000, 7_800_000, 14_340_000])
  each('takes nothing off a lost wait 1 ms under 60 minutes on one hour', 'pings', LOST, 3_599_999, '1h', [10_810_000, 12_120_000, 14_340_000])
  each('keeps the cache with the last ping of the give-up point', 'pings', KEPT, AT_POINT, '5m', [10_490_000, 10_480_000, 10_660_000])
  each('takes off the lost write at the give-up point', 'pings', LOST, AT_POINT, '5m', [10_000_000, 10_000_000, 10_200_000])
  each('loses the pings past it and writes the cache again', 'pings', KEPT, PAST, '5m', [14_900_000, 14_800_000, 14_800_000])
  each('writes the cache again past it also after a one-hour request', 'pings', KEPT, PAST, '1h', [14_900_000, 14_800_000, 14_800_000])
  each('adds only the pings for a lost wait past it', 'pings', LOST, PAST, '5m', [14_410_000, 14_320_000, 14_340_000])
  each('writes no more again than was in the cache', 'pings', MORE, PAST, '5m', [14_950_000, 14_900_000, 15_000_000])

  test('the number of pings is a whole number, rounded down', () => {
    const cost = (ms: number) => costOf(twoRequests('claude-opus-5-6', KEPT, ms, '5m', { kind: 'helper' }), 'pings')
    expect([cost(539_999), cost(540_000)]).toEqual([5_880_000, 6_080_000])
  })
})

describe('The read price and the cost now', () => {
  test('each request has the read price of its own model', () => {
    const requests = [...MODELS, undefined].map((model) => req({ model, read: 1_000 }))
    expect(costOf(run({ requests }), '5m')).toBe(11_000)
  })

  test('the cost now is that at the run\'s own lifetime', () => {
    const main = (ttl: Run['ttl']) => twoRequests('claude-opus-5-6', LOST, 600_000, '5m', { ttl })
    expect([costNow(main('5m')), costNow(main('1h'))]).toEqual([9_520_000, 8_200_000])
  })

  test('a headless run on five minutes has no pings in its cost now', () => {
    const headless = twoRequests('claude-opus-5-6', LOST, 600_000, '5m', { kind: 'headless' })
    expect(costNow(headless)).toBe(9_520_000)
  })

  const opusHelper = (second: Second, ms: number, before: Wait['before'], ttl: Run['ttl'] = '5m') =>
    costNow(twoRequests('claude-opus-5-6', second, ms, before, { kind: 'helper', ttl }))

  test('a helper on five minutes as it was has the pings of a kept wait', () => {
    // 2 pings for ten minutes, none after a one-hour request, and the give-up point's 24 of the 25 that a wait has room for
    expect([opusHelper(KEPT, 600_000, '5m'), opusHelper(KEPT, 600_000, '1h'), opusHelper(KEPT, 6_750_000, '5m')]).toEqual([
      6_080_000, 5_680_000, 10_480_000,
    ])
  })

  test('a helper on five minutes as it was has no pings for a lost wait', () => {
    expect([opusHelper(LOST, 600_000, '5m'), opusHelper(LOST, 600_000, '5m', '1h')]).toEqual([9_520_000, 8_200_000])
  })
})

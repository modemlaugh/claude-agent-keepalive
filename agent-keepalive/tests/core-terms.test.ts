// docs/design.md, "Terms" (weighted tokens, the read price) and "A ping's
// outcome" (the outcome table): the core's helpers readPrice, weightedCost
// and classify.
import { describe, expect, test } from 'claude-code/testing'
import { classify, readPrice, weightedCost } from '../hooks/core'
import { MODEL, OTHER_MODEL, near, usage } from './core-fixtures'

describe('Terms: the read price', () => {
  test('an opus-5-5 model reads at 0.05', () => {
    expect(readPrice('claude-opus-5-5')).toBe(0.05)
  })
  test('a sonnet-5-5 model reads at 0.05', () => {
    expect(readPrice('claude-sonnet-5-5')).toBe(0.05)
  })
  test('an id that contains sonnet-5-5 with more around it reads at 0.05', () => {
    expect(readPrice('claude-sonnet-5-5-20260101')).toBe(0.05)
  })
  test('an opus-5-6 or a sonnet-5-6 model reads at 0.05', () => {
    expect(readPrice('claude-opus-5-6')).toBe(0.05)
    expect(readPrice('claude-sonnet-5-6')).toBe(0.05)
  })
  test('a fable or a mythos model of 5.1 or 5.2 reads at 0.025', () => {
    expect(readPrice('claude-fable-5-1')).toBe(0.025)
    expect(readPrice('claude-fable-5-2')).toBe(0.025)
    expect(readPrice('claude-mythos-5-1')).toBe(0.025)
    expect(readPrice('claude-mythos-5-2')).toBe(0.025)
  })
  test('a platform prefix, a date or a context suffix around the id does not change the price', () => {
    expect(readPrice('global.anthropic.claude-opus-5-6')).toBe(0.05)
    expect(readPrice('claude-opus-5-6[1m]')).toBe(0.05)
    expect(readPrice('claude-fable-5-2-20261101')).toBe(0.025)
    expect(readPrice('claude-fable-5-2[1m]')).toBe(0.025)
  })
  test('any other model reads at 0.1', () => {
    expect(readPrice('claude-opus-4-1')).toBe(0.1)
    expect(readPrice('claude-sonnet-4-5')).toBe(0.1)
    expect(readPrice('claude-haiku-4-5')).toBe(0.1)
    expect(readPrice('claude-opus-5')).toBe(0.1)
    expect(readPrice('claude-sonnet-5')).toBe(0.1)
    expect(readPrice('claude-haiku-5-5')).toBe(0.1)
    expect(readPrice('claude-fable-5')).toBe(0.1)
  })
  test('the first digit of a date is not a minor version', () => {
    expect(readPrice('claude-fable-5-20260609')).toBe(0.1)
    expect(readPrice('claude-mythos-5-20260609')).toBe(0.1)
  })
})

describe('Terms: weighted tokens', () => {
  test('an uncached input token weighs 1', () => {
    near(weightedCost(usage({ read: 0, write: 0, input: 100 })), 100)
  })
  test('an output token weighs 5', () => {
    near(weightedCost(usage({ read: 0, write: 0, input: 0, output: 100 })), 500)
  })
  test('a cache read weighs the read price of the usage model (0.05)', () => {
    near(weightedCost(usage({ read: 1_000, write: 0, input: 0, model: MODEL })), 50)
  })
  test('a cache read weighs the read price of the usage model (0.1)', () => {
    near(weightedCost(usage({ read: 1_000, write: 0, input: 0, model: OTHER_MODEL })), 100)
  })
  test('a cache write the usage does not split by lifetime weighs as a five-minute write (1.25)', () => {
    near(weightedCost(usage({ read: 0, write: 100, input: 0 })), 125)
  })
  test('a split five-minute write weighs 1.25', () => {
    near(weightedCost(usage({ read: 0, write: 100, input: 0, w5m: 100, w1h: 0 })), 125)
  })
  test('a split one-hour write weighs 2', () => {
    near(weightedCost(usage({ read: 0, write: 100, input: 0, w5m: 0, w1h: 100 })), 200)
  })
  test('a split write weighs each part at its own price', () => {
    near(weightedCost(usage({ read: 0, write: 400, input: 0, w5m: 100, w1h: 300 })), 725)
  })
  test('every kind adds up', () => {
    // 100 + 400 * 1.25 + 10000 * 0.05 + 20 * 5
    near(weightedCost(usage({ read: 10_000, write: 400, input: 100, output: 20 })), 1_200)
  })
})

describe("A ping's outcome: classify", () => {
  // P = R + W + I = 1000 in every row; output tokens are not part of P.
  test('reused at R = 0.9 * P', () => {
    expect(classify(usage({ read: 900, write: 0, input: 100 }))).toBe('reused')
  })
  test('not reused just below R = 0.9 * P (partly)', () => {
    expect(classify(usage({ read: 899, write: 0, input: 101 }))).toBe('partly')
  })
  test('reused with all of P read', () => {
    expect(classify(usage({ read: 1_000, write: 0, input: 0 }))).toBe('reused')
  })
  test('output tokens do not count toward P', () => {
    expect(classify(usage({ read: 900, write: 0, input: 100, output: 5_000 }))).toBe('reused')
  })
  test('rewritten at W = 0.5 * P', () => {
    expect(classify(usage({ read: 0, write: 500, input: 500 }))).toBe('rewritten')
  })
  test('not rewritten just below W = 0.5 * P (partly)', () => {
    expect(classify(usage({ read: 0, write: 499, input: 501 }))).toBe('partly')
  })
  test('rewritten with all of P written', () => {
    expect(classify(usage({ read: 0, write: 1_000, input: 0 }))).toBe('rewritten')
  })
  test('a usage that is reused is not rewritten, whatever it wrote', () => {
    // R = 0.9 * P and W = 0.1 * P: the reused row comes first
    expect(classify(usage({ read: 900, write: 100, input: 0 }))).toBe('reused')
  })
  test('uncached at R + W == 0', () => {
    expect(classify(usage({ read: 0, write: 0, input: 1_000 }))).toBe('uncached')
  })
  test('one written token is no longer uncached (partly)', () => {
    expect(classify(usage({ read: 0, write: 1, input: 999 }))).toBe('partly')
  })
  test('one read token is no longer uncached (partly)', () => {
    expect(classify(usage({ read: 1, write: 0, input: 999 }))).toBe('partly')
  })
  test('partly for any other usage', () => {
    expect(classify(usage({ read: 500, write: 200, input: 300 }))).toBe('partly')
  })
  test('unknown when the step ended with no usage', () => {
    expect(classify(null)).toBe('unknown')
  })
})

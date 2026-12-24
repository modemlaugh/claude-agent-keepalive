// the helper's sums and the rule for `kept`. docs/design.md, "What the pings
// saved". the counts below are made up; each wait's are shaped like one kind
// of return: kept whole, kept in part, lost.
import { describe, expect, test } from 'claude-code/testing'
import { holdsReturn, keptOf, sumsOf } from '../hooks/core'

const sums = (read: number, write: number, input = 2) => ({ read, write, input })
/** the last ping of a wait: its prefix, what it read, and whether it was `partly` with no write */
const ping = (read: number, write: number, input: number) => ({
  prefix: read + write + input,
  pingRead: read,
  isPart: read * 10 < (read + write + input) * 9 && write === 0,
})

describe('the sums of a helper', () => {
  const entry = (read: number, write: number, input: number) => ({
    model: 'claude-opus-5-5',
    input_tokens: input,
    output_tokens: 7,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
  })

  test('add the read, the write and the uncached input of each model', () => {
    expect(sumsOf([entry(100, 20, 3), entry(50, 5, 1)])).toEqual({ read: 150, write: 25, input: 4 })
  })

  test('are unknown with no entry, and with an entry that cannot be read', () => {
    const bad = [undefined, null, 'x', [], [undefined], [entry(1, 1, 1), { input_tokens: 1 }], [entry(-1, 1, 1)], [entry(Infinity, 1, 1)]]
    expect(bad.map(sumsOf)).toEqual(bad.map(() => undefined))
  })
})

describe('the rule for `kept`, on each kind of return', () => {
  test('kept whole by the ping', () => {
    expect(keptOf(ping(39_855, 0, 88), sums(39_855, 197))).toBe('whole')
  })

  test('kept in part: the ping did not read the last message, and it was written again', () => {
    expect(keptOf(ping(20_209, 0, 22_516), sums(20_209, 23_714))).toBe('part')
    expect(keptOf(ping(22_000, 0, 21_807), sums(22_000, 21_914))).toBe('part')
  })

  test('lost: only the head that every session shares was read', () => {
    expect(keptOf({ prefix: 40_846, pingRead: 20_000, isPart: true }, sums(9_570, 34_243))).toBe('lost')
    expect(keptOf({ prefix: 39_863, pingRead: 39_800, isPart: false }, sums(8_640, 31_381))).toBe('lost')
  })

  test('kept whole over a short wait', () => {
    expect(keptOf({ prefix: 67_163, pingRead: 67_000, isPart: false }, sums(67_161, 128))).toBe('whole')
    expect(keptOf({ prefix: 43_792, pingRead: 43_700, isPart: false }, sums(43_790, 120))).toBe('whole')
  })

  test('the line for `whole` is nine tenths of the prefix', () => {
    const last = { prefix: 100_000, pingRead: 100_000, isPart: false }
    expect([keptOf(last, sums(0, 10_000, 0)), keptOf(last, sums(0, 9_999, 2))]).toEqual(['whole', 'lost'])
  })

  test('a ping that wrote, or that was not `partly`, keeps no part', () => {
    expect(keptOf({ prefix: 42_725, pingRead: 20_209, isPart: false }, sums(20_209, 23_714))).toBe('lost')
  })

  test('the line for `part` is nine tenths of what the ping read', () => {
    const last = { prefix: 100_000, pingRead: 50_000, isPart: true }
    expect([keptOf(last, sums(0, 54_998)), keptOf(last, sums(0, 55_000))]).toEqual(['part', 'lost'])
  })

  test('a growth with two requests: what the second wrote counts against the cache, never for it', () => {
    const second = (g: ReturnType<typeof sums>) => sums(g.read + 43_800, g.write + 300, g.input + 2)
    expect(keptOf({ prefix: 40_846, pingRead: 20_000, isPart: true }, second(sums(9_570, 34_243)))).toBe('lost')
    expect(keptOf(ping(20_209, 0, 22_516), second(sums(20_209, 23_714)))).toBe('part')
    expect(keptOf(ping(39_855, 0, 88), second(sums(39_855, 197)))).toBe('whole')
    // new content as large as a tenth of the prefix: less is said than was kept
    expect(keptOf(ping(39_855, 0, 88), sums(79_910, 4_000))).toBe('lost')
  })
})

describe('whether a growth holds the return', () => {
  test('a request after the wait holds the prefix again', () => {
    expect(holdsReturn(100_000, sums(9_000, 92_000))).toBe(true)
    expect(holdsReturn(100_000, sums(89_998, 0))).toBe(true)
    expect(holdsReturn(100_000, sums(89_997, 0))).toBe(false)
    expect(holdsReturn(100_000, sums(0, 0, 0))).toBe(false)
  })

  test('a growth with a count below 0 holds nothing: the sums started over', () => {
    expect(holdsReturn(100_000, sums(200_000, 0, -5))).toBe(false)
    expect(holdsReturn(100_000, sums(200_000, -1))).toBe(false)
  })
})

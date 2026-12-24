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
/** a ping that read all of 100,000, and one that read half of it and wrote nothing */
const ALL = { prefix: 100_000, pingRead: 100_000, isPart: false }
const HALF = { prefix: 100_000, pingRead: 50_000, isPart: true }
const whole = (keptTokens: number) => ({ kept: 'whole', keptTokens })
const part = (keptTokens: number) => ({ kept: 'part', keptTokens })
const LOST = { kept: 'lost' }
const UNKNOWN = { kept: 'unknown' }

describe('the sums of a helper', () => {
  const OPUS = 'claude-opus-5-5'
  const entry = (read: number, write: number, input: number, model = OPUS) => ({
    model,
    input_tokens: input,
    output_tokens: 7,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
  })

  test('are the read, the write and the uncached input of the model that its requests go to', () => {
    expect(sumsOf([entry(100, 20, 3)], OPUS)).toEqual({ read: 100, write: 20, input: 3 })
    expect(sumsOf([entry(100, 20, 3), entry(50, 5, 1)], OPUS)).toEqual({ read: 150, write: 25, input: 4 })
  })

  test('leave out a web tool’s request to another model', () => {
    // as a helper's row had it that fetched a page
    const page = entry(0, 0, 253, 'claude-haiku-5-5')
    expect(sumsOf([entry(67_391, 25_222, 8), page], OPUS)).toEqual({ read: 67_391, write: 25_222, input: 8 })
    expect(sumsOf([page], OPUS)).toEqual({ read: 0, write: 0, input: 0 })
  })

  test('note another model that used the cache: it can be the helper’s own, from before a change', () => {
    for (const other of [entry(9, 0, 3, 'claude-sonnet-5-6'), entry(0, 9, 3, 'claude-sonnet-5-6')]) {
      expect(sumsOf([other, entry(100, 20, 3)], OPUS)).toEqual({ read: 100, write: 20, input: 3, hasOthers: true })
    }
  })

  test('are unknown when the model of an entry, or of the helper, is not known', () => {
    expect(sumsOf([entry(100, 20, 3), { ...entry(0, 0, 1), model: undefined }], OPUS)).toBeUndefined()
    expect(sumsOf([entry(100, 20, 3)], undefined)).toBeUndefined()
  })

  test('are unknown with no entry, and with an entry that cannot be read', () => {
    const bad = [undefined, null, 'x', [], [undefined], [entry(1, 1, 1), { model: OPUS, input_tokens: 1 }], [entry(-1, 1, 1)], [entry(Infinity, 1, 1)]]
    expect(bad.map(entries => sumsOf(entries, OPUS))).toEqual(bad.map(() => undefined))
  })
})

describe('the rule for `kept`, when one request holds the prefix: it goes by what that request read', () => {
  test('kept whole by the ping', () => {
    expect(keptOf(ping(39_855, 0, 88), sums(39_855, 197))).toEqual(whole(39_855))
  })

  test('kept in part: the ping did not read the last message, and it was written again', () => {
    expect(keptOf(ping(20_209, 0, 22_516), sums(20_209, 23_714))).toEqual(part(20_209))
    expect(keptOf(ping(22_000, 0, 21_807), sums(22_000, 21_914))).toEqual(part(22_000))
  })

  test('lost: only the head that every session shares was read', () => {
    expect(keptOf({ prefix: 40_846, pingRead: 20_000, isPart: true }, sums(9_570, 34_243))).toEqual(LOST)
    expect(keptOf({ prefix: 39_863, pingRead: 39_800, isPart: false }, sums(8_640, 31_381))).toEqual(LOST)
  })

  test('kept whole over a short wait', () => {
    expect(keptOf({ prefix: 67_163, pingRead: 67_000, isPart: false }, sums(67_161, 128))).toEqual(whole(67_161))
    expect(keptOf({ prefix: 43_792, pingRead: 43_700, isPart: false }, sums(43_790, 120))).toEqual(whole(43_790))
  })

  test('a large new result takes nothing from a cache that was read back', () => {
    expect(keptOf(ALL, sums(99_500, 15_000))).toEqual(whole(99_500))
    expect(keptOf(ping(20_000, 0, 20_000), sums(20_000, 22_500))).toEqual(part(20_000))
  })

  test('the line for `whole` is nine tenths of the prefix', () => {
    expect([keptOf(ALL, sums(90_000, 10_000)), keptOf(ALL, sums(89_999, 10_001))]).toEqual([whole(90_000), LOST])
  })

  test('the line for `part` is nine tenths of what the ping read', () => {
    expect([keptOf(HALF, sums(45_000, 56_000)), keptOf(HALF, sums(44_999, 56_000))]).toEqual([part(45_000), LOST])
  })

  test('a ping that wrote, or that was not `partly`, keeps no part', () => {
    expect(keptOf({ prefix: 42_725, pingRead: 20_209, isPart: false }, sums(20_209, 23_714))).toEqual(LOST)
  })

  test('what was kept is at most the prefix, and for a part at most what the ping read', () => {
    expect(keptOf(ALL, sums(100_050, 300))).toEqual(whole(100_000))
    expect(keptOf(HALF, sums(60_000, 41_000))).toEqual(part(50_000))
  })

  test('a growth under two prefixes holds it once: the line is 1.8 times the prefix', () => {
    expect(keptOf(ALL, sums(99_500, 80_499, 0))).toEqual(whole(99_500))
    expect(keptOf(ALL, sums(99_500, 80_500, 0))).toEqual(UNKNOWN)
  })

  test('a larger one that read a part can begin with the waiting request, and hold a lost return: no part is sure', () => {
    expect(keptOf(HALF, sums(50_000, 129_999, 0))).toEqual(part(50_000))
    expect(keptOf(HALF, sums(50_000, 130_000, 0))).toEqual(UNKNOWN)
    expect(keptOf(ping(20_209, 0, 22_516), sums(20_209, 70_000))).toEqual(UNKNOWN)
  })

  test('and one that read less than any ping did is lost, however large it is', () => {
    expect([keptOf(HALF, sums(44_999, 200_000)), keptOf(HALF, sums(45_000, 200_000))]).toEqual([LOST, UNKNOWN])
    expect([keptOf(ALL, sums(89_999, 100_000)), keptOf(ALL, sums(90_000, 100_000))]).toEqual([LOST, UNKNOWN])
  })
})

describe('the rule for `kept`, when more requests can hold the prefix', () => {
  /** a growth and one more request, that read all of the one before it */
  const more = (g: ReturnType<typeof sums>, size: number, fresh: number) => sums(g.read + size, g.write + fresh, g.input + 2)

  test('a second request in the growth leaves the answer', () => {
    expect(keptOf({ prefix: 40_846, pingRead: 20_000, isPart: true }, more(sums(9_570, 34_243), 43_813, 300))).toEqual(LOST)
    // the mean prompt, less all that was written: 44,075 - 24,018 and 40,204 - 501
    expect(keptOf(ping(20_209, 0, 22_516), more(sums(20_209, 23_714), 43_923, 300))).toEqual(part(20_057))
    expect(keptOf(ping(39_855, 0, 88), more(sums(39_855, 197), 40_052, 300))).toEqual(whole(39_703))
  })

  test('what was kept is a whole number, and at most what was read back', () => {
    expect(keptOf(ALL, more(sums(99_500, 7_000), 106_500, 301))).toEqual(whole(99_347))
  })

  test('large new content that the numbers cannot place is `unknown`, never `lost`', () => {
    expect(keptOf(ALL, more(sums(99_500, 15_000), 114_500, 300))).toEqual(whole(99_348))
    expect(keptOf(ALL, more(sums(99_500, 15_000), 114_500, 25_000))).toEqual(UNKNOWN)
  })

  test('`lost` needs a read that leaves less than nine tenths once a second request took the prefix', () => {
    expect(keptOf(ALL, sums(179_999, 60_000, 0))).toEqual(LOST)
    expect(keptOf(ALL, sums(180_000, 60_000, 0))).toEqual(UNKNOWN)
  })

  test('a read up to the prefix can be of one request', () => {
    expect(keptOf(ALL, sums(100_000, 90_000, 0))).toEqual(UNKNOWN)
    expect(keptOf(ALL, sums(100_001, 90_000, 0))).toEqual(LOST)
  })

  test('after a ping that read a part, `lost` also needs less than nine tenths of that', () => {
    expect(keptOf(HALF, sums(135_000, 80_000, 0))).toEqual(UNKNOWN)
    expect(keptOf(HALF, sums(134_999, 80_000, 0))).toEqual(LOST)
    expect(keptOf(ALL, sums(135_000, 80_000, 0))).toEqual(LOST)
  })
})

describe('made-up growths whose truth is known', () => {
  /** the same numbers in each run */
  function numbers(seed: number) {
    let s = seed
    const next = () => (s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0) / 4_294_967_296
    const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1))
    return { next, int }
  }

  test('no more is said than was read back, no kept cache is called lost, and no lost one kept', () => {
    const { next, int } = numbers(7)
    const wrong: unknown[] = []
    const seen: Record<string, number> = {}
    for (let i = 0; i < 24_000; i++) {
      const kind = ['whole', 'part', 'lost'][i % 3]!
      const count = 1 + (Math.floor(i / 3) % 4)
      const prompt = int(15_000, 400_000)
      const prefix = prompt + int(50, 150)
      const isPart = kind === 'part' || next() < 0.3
      const partRead = Math.floor(prompt * (0.15 + 0.73 * next()))
      const head = next() < 0.5 ? 0 : int(8_000, 14_000)
      const first = kind === 'whole' ? prompt - int(0, 60) : kind === 'part' ? partRead : head
      const pingRead = isPart ? partRead : prefix - int(50, 150)
      const growth = { read: 0, write: 0, input: 0 }
      let size = prompt
      let read = first
      for (let k = 0; k < count; k++) {
        size += next() < 0.67 ? int(60, 1_500) : int(1_500, 60_000)
        growth.read += read
        growth.write += size - read - 2
        growth.input += 2
        // the next request reads all of this one
        read = size
      }
      const truth = first * 10 >= prefix * 9 ? 'whole' : isPart && first * 10 >= pingRead * 9 ? 'part' : 'lost'
      const said = keptOf({ prefix, pingRead, isPart }, growth)
      seen[`${count} ${truth} ${said.kept}`] = (seen[`${count} ${truth} ${said.kept}`] ?? 0) + 1
      const tokens = said.keptTokens ?? 0
      const isRight =
        said.kept === truth ||
        (said.kept === 'unknown' && !(count === 1 && truth === 'lost')) ||
        // after a ping that read a part, `part` can be all that is sure of a whole read
        (said.kept === 'part' && truth === 'whole')
      if (!isRight || tokens > first || !Number.isInteger(tokens)) wrong.push({ prefix, pingRead, isPart, growth, first, truth, said })
    }
    expect(wrong.slice(0, 3)).toEqual([])
    // and it does say something: with one request nearly always, with two mostly
    expect(seen['1 whole whole']!).toBeGreaterThan(1_800)
    expect(seen['2 whole whole']!).toBeGreaterThan(1_200)
    expect(seen['2 part part']!).toBeGreaterThan(700)
    expect(seen['2 lost lost']!).toBeGreaterThan(1_200)
  })
})

describe('whether a growth holds the return', () => {
  test('a request after the wait holds the prefix again', () => {
    expect(holdsReturn(100_000, 0, sums(9_000, 92_000))).toBe(true)
    expect(holdsReturn(100_000, 0, sums(89_998, 0))).toBe(true)
    expect(holdsReturn(100_000, 0, sums(89_997, 0))).toBe(false)
    expect(holdsReturn(100_000, 0, sums(0, 0, 0))).toBe(false)
  })

  test('and is larger than the waiting request with its answer: else it is that request', () => {
    expect(holdsReturn(100_000, 100_500, sums(100_000, 498))).toBe(false)
    expect(holdsReturn(100_000, 100_500, sums(100_000, 499))).toBe(true)
  })

  test('a growth with a count below 0 holds nothing: the sums started over', () => {
    expect(holdsReturn(100_000, 0, sums(200_000, 0, -5))).toBe(false)
    expect(holdsReturn(100_000, 0, sums(200_000, -1))).toBe(false)
    expect(holdsReturn(100_000, 0, sums(-1, 200_000))).toBe(false)
  })

  test('a ping that measured no prefix leaves nothing to compare with', () => {
    expect(holdsReturn(0, 0, sums(100_000, 200))).toBe(false)
  })
})

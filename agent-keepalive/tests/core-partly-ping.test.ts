// a ping that read a part of its prefix and wrote nothing renewed that part
// (docs/design.md, "A ping's outcome"): the pings go on while they have cost
// less than the part is worth, and the helper does not count as warm.
import { describe, expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG, readPrice, warmCount, weightedCost } from '../hooks/core'
import { DUE, REUSED, T0, fresh, helper, launchOne, lines, measure, one, tickAt, usage } from './core-fixtures'

const A = [helper('helper-a', T0)]
const PART = usage({ read: 70_000, write: 0, input: 30_000, output: 1 })
const count = (state: ReturnType<typeof fresh>, now: number) => warmCount(state, { now, agents: A, config: DEFAULT_CONFIG })

describe('renewing the part that a ping reads', () => {
  for (const [model, price, read, input] of [
    ['claude-fable-5-1', 0.025, 40, 43],
    ['claude-opus-5-5', 0.05, 20, 18],
    ['claude-opus-4-1', 0.1, 20, 16],
  ] as const) {
    for (const below of [false, true]) {
      test(`${model} ${below ? 'continues one token below' : 'suspends exactly at'} the saving`, () => {
        const agents = [helper('helper-a', T0, { model })]
        const u = usage({ read, write: 0, input: input - Number(below), output: 1 })
        expect(u.cache_read_input_tokens < 0.9 * (read + u.input_tokens)).toBe(true)
        expect(readPrice(model)).toBe(price)
        expect((1.25 - price) * read).toBe(input + 5 + price * read)
        expect(weightedCost(u, model)).toBe((1.25 - price) * read - Number(below))
        const a = launchOne(fresh(), T0 + DUE, agents)
        const m = measure(a.state, a.id, T0 + DUE + 1_000, u)
        expect(m.state.helpers['helper-a']?.mark).toBe(below ? undefined : 'suspended')
        expect(lines(m.logs, 'stop').length).toBe(below ? 0 : 1)
        expect(m.state.helpers['helper-a']?.base).toBe(below ? T0 + DUE + 1_000 : T0)
      })
    }
  }

  for (const [model, priceFortieths, covered] of [
    ['claude-fable-5-1', 1, 400],
    ['claude-opus-5-5', 2, 100],
    ['claude-opus-4-1', 4, 100],
  ] as const) {
    test(`${model} suspends at every whole-input saving through 2000 read tokens`, () => {
      let cases = 0
      for (let read = 1; read <= 2_000; read++) {
        const input = (50 - 2 * priceFortieths) * read / 40 - 5
        if (!Number.isInteger(input) || input < 0 || read >= 0.9 * (read + input)) continue
        cases++
        for (const below of [false, true]) {
          const agents = [helper('helper-a', T0, { model })]
          const a = launchOne(fresh(), T0 + DUE, agents)
          const m = measure(a.state, a.id, T0 + DUE + 1_000,
            usage({ read, write: 0, input: input - Number(below), output: 1 }))
          expect(m.state.helpers['helper-a']?.mark).toBe(below ? undefined : 'suspended')
        }
      }
      expect(cases).toBe(covered)
    })
  }

  test('moves the base to the start and launches exactly at the new due time without warming', () => {
    const a = launchOne(fresh(), T0 + DUE, A)
    const start = T0 + DUE + 1_000
    const m = measure(a.state, a.id, start, PART)
    expect(m.state.helpers['helper-a']?.base).toBe(start)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.warm).toBe(false)
    expect(count(m.state, start + 1_000)).toBe(0)
    expect(lines(m.logs, 'stop')).toEqual([])
    expect(one(lines(m.logs, 'ping')).outcome).toBe('partly')
    const early = tickAt(m.state, start + DUE - 1, A)
    expect(early.launches).toEqual([])
    expect(tickAt(early.state, start + DUE, A).launches).toHaveLength(1)
  })

  test('counts all costs and stops once on the third ping, leaving its base unchanged', () => {
    let state = fresh()
    let base = T0
    for (let n = 1; n <= 3; n++) {
      const a = launchOne(state, base + DUE, A)
      const m = measure(a.state, a.id, base + DUE + 1_000, PART)
      expect(m.state.helpers['helper-a']?.spent).toBe(n * 33_505)
      expect(lines(m.logs, 'stop').map(l => l.reason)).toEqual(n === 3 ? ['suspended'] : [])
      expect(m.state.helpers['helper-a']?.base).toBe(n === 3 ? base : base + DUE + 1_000)
      state = m.state
      if (n < 3) base += DUE + 1_000
    }
    for (let now = base + DUE + 5_000; now <= base + 900_000; now += 5_000) {
      const t = tickAt(state, now, A)
      expect(t.launches).toEqual([])
      expect(t.logs).toEqual([])
      state = t.state
    }
  })

  test('a superseded result logs its cost and changes no helper state', () => {
    const a = launchOne(fresh(), T0 + DUE, A)
    const next = tickAt(a.state, T0 + DUE + 5_000, [helper('helper-a', T0 + DUE + 2_000)])
    const m = measure(next.state, a.id, T0 + DUE + 1_000, PART)
    expect(m.state.helpers).toEqual(next.state.helpers)
    const line = one(lines(m.logs, 'ping'))
    expect(line.cost).toBe(33_505)
    expect(line.superseded).toBe(true)
    expect(line.spent).toBeUndefined()
    expect(lines(m.logs, 'stop')).toEqual([])
  })

  test('a partly renewal clears warmth and a later reused renewal restores it', () => {
    let state = fresh()
    let base = T0
    for (const [u, warm] of [[REUSED, true], [PART, false], [REUSED, true]] as const) {
      const a = launchOne(state, base + DUE, A)
      const m = measure(a.state, a.id, base + DUE + 1_000, u)
      expect(m.state.helpers['helper-a']?.warm).toBe(warm)
      expect(count(m.state, base + DUE + 2_000)).toBe(Number(warm))
      state = m.state
      base += DUE + 1_000
    }
  })

  test('at the saving after a reused ping: suspended, with the base and the warmth of the reused one', () => {
    const a = launchOne(fresh(), T0 + DUE, A)
    const reused = T0 + DUE + 1_000
    const b = launchOne(measure(a.state, a.id, reused, REUSED).state, reused + DUE, A)
    const m = measure(b.state, b.id, reused + DUE + 1_000, usage({ read: 30_000, write: 0, input: 70_000, output: 1 }))
    expect(m.state.helpers['helper-a']?.mark).toBe('suspended')
    expect(m.state.helpers['helper-a']?.base).toBe(reused)
    expect(count(m.state, reused + 299_999)).toBe(1)
    expect(count(m.state, reused + 300_000)).toBe(0)
  })

  test("compares with the price of the helper's model, and charges that of the result's", () => {
    // Cost 481 is below the helper's saving 490, above the result's 460.
    const agents = [helper('helper-a', T0, { model: 'claude-fable-5-1' })]
    const b = launchOne(fresh(), T0 + DUE, agents)
    const m = measure(b.state, b.id, T0 + DUE + 1_000, usage({ read: 400, write: 0, input: 436, output: 1 }), DEFAULT_CONFIG, 'claude-opus-4-1')
    expect(m.state.helpers['helper-a']?.spent).toBe(481)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(m.state.helpers['helper-a']?.base).toBe(T0 + DUE + 1_000)
  })
})

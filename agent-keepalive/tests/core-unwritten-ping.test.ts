// a ping that read a part of its prefix and wrote nothing: docs/design.md,
// "A ping's outcome". It left the cache as it was, so the next ping of the
// generation would read the same: there is none.
import { describe, expect, test } from 'claude-code/testing'
import { DUE, REUSED, T0, fresh, helper, launchOne, lines, measure, near, one, tickAt, usage, wholePing } from './core-fixtures'

const L0 = T0 + DUE
const R0 = L0 + 1_000
const A = [helper('helper-a', T0)]
// a helper on its first request: the system prompt and the tools are read, its one message is not.
const HEAD_ONLY = usage({ read: 30_000, write: 0, input: 70_000, output: 1 })

describe('a partly read ping that wrote nothing', () => {
  test('suspends the generation, with one stop line and its cost in the spend', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, HEAD_ONLY)
    expect(one(lines(m.logs, 'ping')).outcome).toBe('partly')
    expect(one(lines(m.logs, 'stop')).reason).toBe('suspended')
    const h = m.state.helpers['helper-a']
    expect(h?.mark).toBe('suspended')
    expect(h?.base).toBe(T0)
    expect(h?.warm).toBe(false)
    // 30000 * 0.05 + 70000 + 5 for the reply
    near(h?.spent, 71_505)
  })
  test('gets no second ping, and logs no second line, for the rest of the generation', () => {
    const a = launchOne(fresh(), L0, A)
    let s = measure(a.state, a.id, R0, HEAD_ONLY).state
    for (let now = L0 + 5_000; now <= T0 + 600_000; now += 5_000) {
      const t = tickAt(s, now, A)
      expect(t.launches).toEqual([])
      expect(t.logs).toEqual([])
      s = t.state
    }
  })
  test('the next request starts a generation that gets its ping as before', () => {
    const a = launchOne(fresh(), L0, A)
    const s = measure(a.state, a.id, R0, HEAD_ONLY).state
    const next = T0 + 330_000
    const B = [helper('helper-a', next)]
    const early = tickAt(s, next + DUE - 1, B)
    expect(early.launches).toEqual([])
    const r = wholePing(early.state, next + DUE, B, next + DUE + 1_000, REUSED)
    expect(one(lines(r.logs, 'ping')).outcome).toBe('reused')
    expect(r.state.helpers['helper-a']?.warm).toBe(true)
  })
  test('one token written is a small write: no mark', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, usage({ read: 30_000, write: 1, input: 69_999, output: 1 }))
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(lines(m.logs, 'stop')).toEqual([])
  })
  test('a reused ping that wrote nothing is no such ping', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, usage({ read: 90_000, write: 0, input: 10_000, output: 1 }))
    expect(one(lines(m.logs, 'ping')).outcome).toBe('reused')
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
  })
  test('of a generation that has ended marks nothing', () => {
    const a = launchOne(fresh(), L0, A)
    const B = [helper('helper-a', L0 + 2_000)]
    const t = tickAt(a.state, L0 + 5_000, B)
    const m = measure(t.state, a.id, R0, HEAD_ONLY)
    expect(m.state.helpers['helper-a']?.mark).toBeUndefined()
    expect(lines(m.logs, 'stop')).toEqual([])
  })
})

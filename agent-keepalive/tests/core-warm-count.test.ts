// docs/design.md, "The status line": N counts the eligible helpers whose
// current generation had a reused ping and whose base + ttlMs is still ahead.
import { describe, expect, test } from 'claude-code/testing'
import { launched, warmCount } from '../hooks/core'
import type { AgentView, CoreState } from '../hooks/core'
import { DUE, REUSED, T0, UNCACHED, config, fresh, helper, launchOne, measure, tickAt, wholePing } from './core-fixtures'

const A = [helper('helper-a', T0)]
const L0 = T0 + DUE
const R0 = L0 + 1_000
const count = (state: CoreState, now: number, agents: readonly AgentView[]) => warmCount(state, { now, agents, config: config() })

describe('The status line: warmCount', () => {
  test('a helper with a reused ping this generation, base + ttlMs ahead, counts', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(count(r.state, R0 + 3_000, A)).toBe(1)
  })
  test('it counts until base + ttlMs', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(count(r.state, R0 + 299_999, A)).toBe(1)
    expect(count(r.state, R0 + 300_001, A)).toBe(0)
  })
  test('a helper with no ping does not count', () => {
    const t = tickAt(fresh(), T0 + 1_000, A)
    expect(count(t.state, T0 + 2_000, A)).toBe(0)
  })
  test('a helper whose ping was not reused does not count', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, UNCACHED)
    expect(count(r.state, R0 + 3_000, A)).toBe(0)
  })
  test('a helper that is no longer eligible does not count (idle)', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(count(r.state, R0 + 3_000, [helper('helper-a', T0, { status: 'idle' })])).toBe(0)
  })
  test('a helper gone from the list does not count', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    expect(count(r.state, R0 + 3_000, [])).toBe(0)
  })
  test('a helper whose new generation has had no reused ping does not count', () => {
    const r = wholePing(fresh(), L0, A, 'ping-1', R0, REUSED)
    const T1 = R0 + 5_000
    const t = tickAt(r.state, L0 + 10_000, [helper('helper-a', T1)])
    expect(count(t.state, L0 + 11_000, [helper('helper-a', T1)])).toBe(0)
  })
  test('a superseded reused ping does not count', () => {
    const a = launchOne(fresh(), L0, A, 'ping-1')
    const T1 = L0 + 3_000
    const t = tickAt(a.state, L0 + 5_000, [helper('helper-a', T1)])
    const m = measure(t.state, 'ping-1', L0 + 6_000, REUSED)
    expect(count(m.state, L0 + 8_000, [helper('helper-a', T1)])).toBe(0)
  })
  test('each warm helper counts', () => {
    const agents = [helper('helper-a', T0), helper('helper-b', T0), helper('helper-c', T0)]
    const t = tickAt(fresh(), L0, agents)
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a', 'helper-b', 'helper-c'])
    let s = t.state
    t.launches.forEach((l, i) => {
      s = launched(s, { key: l.key, pingId: `ping-${i + 1}`, at: L0, config: config() }).state
    })
    s = measure(s, 'ping-1', R0, REUSED).state
    s = measure(s, 'ping-2', R0, REUSED).state
    s = measure(s, 'ping-3', R0, UNCACHED).state
    expect(count(s, R0 + 3_000, agents)).toBe(2)
  })
})

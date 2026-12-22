// docs/design.md, "A ping's life" ("Refused") and "Edge cases" ("Refused
// pings"): a call that threw frees its slot and adds nothing, and the helper
// comes after the ones that were not refused.
import { describe, expect, test } from 'claude-code/testing'
import { warmCount } from '../hooks/core'
import type { AgentView, CoreState } from '../hooks/core'
import { REUSED, config, copy, fresh, helper, launchOne, lines, measure, one, refuse, tickAt } from './core-fixtures'

const A = [helper('helper-a', 1_000_000)]
const PING = 'helper-a@1270000'
const launched = (agents: readonly AgentView[] = A) => launchOne(fresh(), 1_270_000, agents)

describe('A refused ping', () => {
  test('a refused ping frees its slot and adds nothing but one skip line', () => {
    const a = launched([helper('helper-a', 1_000_000, { pendingTool: { name: 'Bash', timeoutMs: 600_000, background: true } })])
    const r = refuse(a.state, PING, 1_270_500)
    expect(r.logs).toEqual([
      {
        v: 1,
        at: 1_270_500,
        event: 'skip',
        session: 'session-1',
        helper: 'helper-a',
        gen: 1_000_000,
        model: 'claude-opus-5-5',
        ttl: '5m',
        reason: 'refused',
        pendingTool: 'Bash',
        pendingTimeoutMs: 600_000,
        pendingBackground: true,
      },
    ])
    expect(r.state.pings).toEqual({})
    const h = r.state.helpers['helper-a']!
    expect([h.pings, h.spent, h.warm, h.mark, h.logged]).toEqual([0, 0, false, undefined, ['refused']])
    expect([r.state.backoffMs, r.state.backoffUntil]).toEqual([0, 0])
    expect(r.state.calibration).toEqual({ pingAfterMs: 270_000, delays: [], lateness: [] })
  })

  test('a refusal leaves no trace in the ping count and the spend of the ping that follows', () => {
    const r = refuse(launched().state, PING, 1_270_000)
    const again = launchOne(r.state, 1_275_000, A)
    expect(again.id).toBe('helper-a@1275000')
    const m = measure(again.state, again.id, 1_275_500, REUSED)
    const h = m.state.helpers['helper-a']!
    expect([h.pings, h.spent, h.warm, h.base]).toEqual([1, 6_000, true, 1_275_500])
    expect(m.state.calibration.delays).toEqual([500])
    expect(warmCount(m.state, { now: 1_277_000, agents: A, config: config() })).toBe(1)
    const normal = measure(launchOne(tickAt(fresh(), 1_270_000, []).state, 1_275_000, A).state, again.id, 1_275_500, REUSED)
    expect(m.logs).toEqual(normal.logs)
    expect({ ...h, logged: [] }).toEqual({ ...normal.state.helpers['helper-a'], logged: [] })
    expect(m.state.pings).toEqual(normal.state.pings)
    expect([m.state.backoffMs, m.state.backoffUntil]).toEqual([normal.state.backoffMs, normal.state.backoffUntil])
    expect(m.state.calibration).toEqual(normal.state.calibration)
    expect(tickAt(m.state, 1_545_500, A).launches).toEqual(tickAt(normal.state, 1_545_500, A).launches)
  })

  test('several refusals in one generation log one line', () => {
    const first = refuse(launched().state, PING, 1_270_000)
    const again = launchOne(first.state, 1_275_000, A)
    const second = refuse(again.state, again.id, 1_275_000)
    expect(first.logs).toHaveLength(1)
    expect([...again.logs, ...second.logs]).toEqual([])
    expect(second.state.pings).toEqual({})
  })

  test('the refusal of a superseded ping frees its slot and says nothing of the new generation', () => {
    const t = tickAt(launched().state, 1_275_000, [helper('helper-a', 1_273_000)])
    const r = refuse(t.state, PING, 1_276_000)
    expect(r.logs).toEqual([])
    expect(r.state.pings).toEqual({})
    const h = r.state.helpers['helper-a']!
    expect([h.gen, h.pings, h.logged]).toEqual([1_273_000, 0, []])
  })

  test('the refusal of a ping whose helper has left the list only frees its slot', () => {
    const t = tickAt(launched().state, 1_275_000, [])
    const r = refuse(t.state, PING, 1_276_000)
    expect(r.logs).toEqual([])
    expect(r.state.pings).toEqual({})
    expect(r.state.helpers).toEqual({})
    expect(r.state.backoffMs).toBe(0)
  })

  test('the refusal of a ping whose helper left the list and came back in the same generation leaves its ping count at 0', () => {
    const gone = tickAt(launched().state, 1_275_000, [])
    const back = tickAt(gone.state, 1_280_000, A)
    expect(back.state.helpers['helper-a']?.pings).toBe(0)
    expect(refuse(back.state, PING, 1_281_000).state.helpers['helper-a']?.pings).toBe(0)
  })

  test('a refusal at the deadline is left to the deadline', () => {
    const a = launched()
    const before = copy(a.state)
    const r = refuse(a.state, PING, 1_330_000)
    expect(r.logs).toEqual([])
    expect(r.state).toEqual(before)
    const t = tickAt(r.state, 1_330_000, A)
    expect(one(lines(t.logs, 'ping')).reason).toBe('deadline')
    expect(lines(t.logs, 'skip', 'refused')).toEqual([])
    // a millisecond earlier the refusal counts
    expect(one(refuse(a.state, PING, 1_329_999).logs).reason).toBe('refused')
  })
})

describe('The order of due pings after a refusal', () => {
  test('as many refused helpers as slots: another due helper comes first at the next tick', () => {
    const four = ['helper-a', 'helper-b', 'helper-c', 'helper-z'].map(id => helper(id, 1_000_000))
    const first = tickAt(fresh(), 1_270_000, four)
    expect(first.launches.map(l => l.id)).toEqual(['helper-a@1270000', 'helper-b@1270000', 'helper-c@1270000'])
    expect(lines(first.logs, 'skip').map(l => [l.helper, l.reason])).toEqual([['helper-z', 'no-slot']])
    let s: CoreState = first.state
    for (const l of first.launches) s = refuse(s, l.id, 1_270_000).state
    const second = tickAt(s, 1_275_000, four)
    expect(second.launches.map(l => l.id)).toEqual(['helper-z@1275000', 'helper-a@1275000', 'helper-b@1275000'])
    expect(lines(second.logs, 'skip').map(l => [l.helper, l.reason])).toEqual([['helper-c', 'no-slot']])
  })

  const cfg = config({ maxInFlight: 1 })
  /** helper-a, last request at 1000000, launched and refused at 1270000 */
  const refusedA = () => {
    const rows = [helper('helper-a', 1_000_000), helper('helper-z', 1_005_000)]
    const a = launchOne(fresh(undefined, cfg), 1_270_000, rows, cfg)
    return { rows, state: refuse(a.state, a.id, 1_270_000, cfg).state }
  }

  test('a refused helper comes after one that was not refused, though its latest is nearer', () => {
    const { rows, state } = refusedA()
    const t = tickAt(state, 1_275_000, rows, cfg)
    expect(t.launches.map(l => l.id)).toEqual(['helper-z@1275000'])
    expect(lines(t.logs, 'skip').map(l => [l.helper, l.reason])).toEqual([['helper-a', 'no-slot']])
  })

  test('a new generation is no longer refused', () => {
    const rows = [helper('helper-a', 1_290_000), helper('helper-z', 1_291_000)]
    const t = tickAt(refusedA().state, 1_295_000, rows, cfg)
    expect(t.launches).toEqual([])
    expect(tickAt(t.state, 1_561_000, rows, cfg).launches.map(l => l.id)).toEqual(['helper-a@1561000'])
  })

  test('a refused helper that is due during a back-off logs backoff, as any other does', () => {
    const { rows, state } = refusedA()
    const t = tickAt({ ...state, backoffMs: 30_000, backoffUntil: 1_300_000 }, 1_275_000, rows, cfg)
    expect(t.launches).toEqual([])
    expect(lines(t.logs, 'skip').map(l => [l.helper, l.reason])).toEqual([['helper-a', 'backoff'], ['helper-z', 'backoff']])
  })
})

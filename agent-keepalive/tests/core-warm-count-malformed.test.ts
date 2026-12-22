// the count of the status line over a list of marked types that no tick has
// merged yet: what is malformed is left out, and what is well-formed counts.
import { expect, test } from 'claude-code/testing'
import { warmCount } from '../hooks/core'
import { DUE, REUSED, T0, config, fresh, helper, wholePing } from './core-fixtures'

for (const bad of [7, [null], [{ project: '/projects/demo', type: 'x', seen: null }]] as unknown[]) {
  test(`warmCount leaves out malformed calibration ${JSON.stringify(bad)} and counts a warm helper`, () => {
    const agents = [{ ...helper('h', T0), type: 'x' }]
    const { state } = wholePing(fresh(), T0 + DUE, agents, T0 + DUE + 1000, REUSED)
    ;(state.calibration as { unshared?: unknown }).unshared = bad
    expect(warmCount(state, { now: T0 + DUE + 3000, agents, config: config() })).toBe(1)
  })
}

test('warmCount keeps a well-formed mark beside a malformed entry', () => {
  const agents = [{ ...helper('h', T0), type: 'x' }]
  const { state } = wholePing(fresh(), T0 + DUE, agents, T0 + DUE + 1000, REUSED)
  ;(state.calibration as { unshared?: unknown }).unshared = [null, {
    project: '/projects/demo', type: 'x',
    seen: [{ id: 'a', at: T0, zero: true }, { id: 'b', at: T0, zero: true }],
  }]
  expect(warmCount(state, { now: T0 + DUE + 3000, agents, config: config() })).toBe(0)
})

// Regression coverage for parentId loops and pingEnded's deadline boundary.
import { expect, test } from 'claude-code/testing'
import { DUE, T0, config, end, fresh, helper, launchOne, one, tickAt } from './core-fixtures'

for (const [name, agents] of [
  ['two helpers naming each other', [helper('helper-a', T0, { parentId: 'helper-b' }), helper('helper-b', T0, { parentId: 'helper-a' })]],
  ['a helper naming itself', [helper('helper-a', T0, { parentId: 'helper-a' })]],
] as const) {
  test(`tick returns without error for a parentId loop: ${name}`, () => {
    // Due, active helpers reach the depth walk. The suite's external time
    // limit catches a regression that makes this synchronous walk hang.
    const t = tickAt(fresh(), T0 + DUE, agents)
    expect(t.launches.map(l => l.helperId)).toEqual(agents.map(a => a.id))
  })
}

for (const status of ['completed', 'failed', 'stopped'] as const) {
  for (const [offset, reason] of [[-1, 'ended-early'], [0, 'deadline'], [1, 'deadline']] as const) {
    test(`pingEnded (${status}) without a first-step result at deadline ${offset} logs ${reason}`, () => {
      const cfg = config()
      const launchAt = T0 + DUE
      const a = launchOne(fresh(), launchAt, [helper('helper-a', T0)], 'ping-1', cfg)
      // No intervening tick: pingEnded itself must classify the report.
      const e = end(a.state, 'ping-1', launchAt + cfg.deadlineMs + offset, cfg, status)
      const line = one(e.logs)
      expect(line.event).toBe('ping')
      expect(line.outcome).toBe('failed')
      expect(line.reason).toBe(reason)
      expect(line.ping).toBe('ping-1')
    })
  }
}

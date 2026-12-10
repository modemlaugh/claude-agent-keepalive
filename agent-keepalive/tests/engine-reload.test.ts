// state and reloads: docs/design.md, "State and reloads". the core's whole
// state is kept in $.state (agent-keepalive.core) after each change, so a
// reload of the plugin resumes the pings in flight, and still owns and
// consumes them.
import { describe, expect, test } from 'claude-code/testing'
import { SECOND, SESSION, T0, acrossReload, at, coreState, pingOf, report, row, session, spawnsOf, step, toolCall } from './engine-harness'

describe('state and reloads', () => {
  test("after a change, $.state holds the core's state under agent-keepalive.core", async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 275 * SECOND - 1)
    const ping = pingOf(w, 'helper-a')
    expect(w.stateSets.length).toBeGreaterThan(0)
    expect(w.stateSets.every(one => one.plugin === 'agent-keepalive' && one.key === 'core')).toBe(true)
    const state = coreState(w) as { pings: Record<string, { helperId: string; pingId?: string }> } | undefined
    expect(state).toMatchObject({ v: 1, session: SESSION, helpers: { 'helper-a': { id: 'helper-a', gen: T0 } } })
    expect(Object.values(state?.pings ?? {})).toEqual([expect.objectContaining({ helperId: 'helper-a', pingId: ping })])
  })

  // the reload comes after the launch and before the ping's first request.
  acrossReload(
    'a reload with a ping in flight: its tools still refused, its later steps ended, its report consumed, no second ping',
    {},
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a')], kept })
      await at(w, 275 * SECOND - 1)
      expect(spawnsOf(w, 'helper-a')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const ping = 'ping-1'
      expect(w.agents.map(one => one.id)).toEqual(['helper-a', ping])
      await w.clock.advance(2 * SECOND)
      await step($, ping, 0)
      expect(w.steps.filter(one => one.agentId === ping).map(one => one.index)).toEqual([0])
      const refused = await toolCall($, ping, { tool: 'Bash', command: 'ls' })
      expect(w.tools.filter(one => one.agentId === ping), "the ping's call never reached the engine").toEqual([])
      expect(('deny' in refused && typeof refused.deny === 'string') || refused.isError === true).toBe(true)
      const later = await step($, ping, 1)
      expect(w.steps.filter(one => one.agentId === ping).map(one => one.index)).toEqual([0])
      expect(later.stopReason).toBe('end_turn')
      expect(later.toolUses).toEqual([])
      const ended = await report($, w, ping)
      expect(typeof ended.consumed).toBe('string')
      expect(w.reports).toEqual([])
      // to the end of the generation's window (T0 + 285 s) and past it.
      await at(w, 300 * SECOND)
      expect(w.spawns, 'no second ping for the same generation').toEqual([])
    },
  )
})

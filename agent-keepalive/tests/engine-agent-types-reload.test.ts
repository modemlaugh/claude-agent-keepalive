// a change of the option in the middle of a generation: docs/design.md,
// "Agent types" (a change of the option reloads the hooks module with the new
// options, the next tick uses the new list, and a ping in flight goes on as
// before), "Eligibility" (rule 6 is checked before the ping time: a helper
// with a ping in flight or one done is held at once) and "The log" (the stop
// line carries the generation's spent and the helper's tool call in
// progress). the kit loads the module afresh for each test, so each case is
// two tests: up to the reload under the old option, then the new option.
import { describe, expect } from 'claude-code/testing'
import type { LogRecord } from '../types'
import { LONG, SECOND, T0, acrossReloadWithOptions, at, logLines, pingOf, report, row, runPing, session, spawnsOf, statusLine, step, toolCall } from './engine-harness'
import type { World } from './engine-harness'

const typeStops = (w: World): LogRecord[] => logLines(w).filter(line => line.event === 'stop' && line.reason === 'agent-type')

// a ping that reused the prefix (the harness's REUSED): 500 + 1.25 * 500 + 99000 * 0.05 + 10 * 5
const REUSED_COST = 6_125

describe('agent types: the option drops the type of a helper that was pinged in this generation', () => {
  acrossReloadWithOptions(
    'the next tick logs its agent-type line with the generation spent and its tool in progress; no ping for the rest of the generation, and it is not counted',
    { timeoutMs: LONG, options: { agentTypes: 'Explore' } },
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-b', { type: 'Explore' })], kept })
      await at(w, 275 * SECOND - 1)
      expect(spawnsOf(w, 'helper-b')).toHaveLength(1)
      await runPing($, w, pingOf(w, 'helper-b'))
      await at(w, 285 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base ☀️1')
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      // the helper starts a long command in the background, and the engine holds it while it runs
      let open = () => undefined as void
      w.gates.set('helper-b', new Promise<void>(resolve => (open = resolve)))
      const running = toolCall($, 'helper-b', { tool: 'Bash', command: 'make test', timeout: 600_000, run_in_background: true })
      try {
        await w.clock.settle()
        await w.clock.advance(5 * SECOND)
        expect(typeStops(w)).toEqual([
          expect.objectContaining({
            helper: 'helper-b',
            gen: T0,
            agentType: 'Explore',
            spent: REUSED_COST,
            pendingTool: 'Bash',
            pendingTimeoutMs: 600_000,
            pendingBackground: true,
          }),
        ])
        expect(await statusLine($, w, 'base')).toBe('base')
        // past the next ping time of the generation (270 s after the ping's request): no ping, no second line
        await at(w, 560 * SECOND)
        expect(w.spawns).toEqual([])
        expect(typeStops(w)).toHaveLength(1)
      } finally {
        open()
        await running
      }
    },
  )
})

describe('agent types: the option drops the type of a helper whose ping is in flight', () => {
  acrossReloadWithOptions(
    'the ping goes on as before: one request, its line, its report consumed; the helper logs agent-type at the next tick and is not counted',
    { timeoutMs: LONG, options: { agentTypes: 'Explore' } },
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-b', { type: 'Explore' })], kept })
      await at(w, 271 * SECOND)
      expect(spawnsOf(w, 'helper-b')).toHaveLength(1)
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      const ping = 'ping-1'
      expect(w.agents.map(one => one.id)).toEqual(['helper-b', ping])
      await w.clock.advance(5 * SECOND)
      expect(typeStops(w).map(line => [line.helper, line.gen, line.agentType, line.spent])).toEqual([['helper-b', T0, 'Explore', 0]])
      // the ping's first request passes (with the engine's own effort: the design's edge cases keep no effort
      // across a reload); its second is ended; its report is consumed
      await step($, ping, 0, 'low')
      expect(w.steps.filter(one => one.agentId === ping).map(one => [one.index, one.effort])).toEqual([[0, 'low']])
      expect((await step($, ping, 1)).stopReason).toBe('end_turn')
      const ended = await report($, w, ping)
      expect(typeof ended.consumed).toBe('string')
      expect(w.reports).toEqual([])
      const pings = logLines(w).filter(line => line.event === 'ping')
      expect(pings.map(line => [line.helper, line.ping, line.outcome, line.spent])).toEqual([['helper-b', ping, 'reused', REUSED_COST]])
      await w.clock.advance(5 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base')
      await at(w, 560 * SECOND)
      expect(w.spawns).toEqual([])
      expect(typeStops(w)).toHaveLength(1)
    },
  )
})

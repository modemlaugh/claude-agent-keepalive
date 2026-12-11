// agent types in the wiring: docs/design.md, "Agent types" and rule 6 of
// "Eligibility". the plugin's option agentTypes reaches the wiring through
// the test's `options`, as the values stored in settings; a row's
// AgentInfo.type reaches the core, which pings only helpers of
// general-purpose and of the types the option names.
import { describe, expect, test } from 'claude-code/testing'
import type { LogRecord } from '../types'
import {
  LONG,
  SECOND,
  T0,
  acrossReloadWithOptions,
  at,
  logLines,
  pingOf,
  report,
  row,
  runPing,
  session,
  spawnsOf,
  statusLine,
  step,
} from './engine-harness'
import type { World } from './engine-harness'

const typeStops = (w: World): LogRecord[] => logLines(w).filter(line => line.event === 'stop' && line.reason === 'agent-type')
const spawned = (w: World): unknown[] => w.spawns.map(one => one.parentAgentId)

describe('agent types: the default (no option)', () => {
  test('only general-purpose helpers are pinged; a helper of another type logs one agent-type stop line, with its agentType', { timeoutMs: LONG }, async ($, on) => {
    const w = await session($, on, {
      agents: [row('helper-a'), row('helper-b', { type: 'Explore' }), row('helper-c', { type: 'Plan' }), row('helper-d', { type: 'General-Purpose' })],
    })
    await at(w, 275 * SECOND - 1)
    expect(spawned(w)).toEqual(['helper-a'])
    expect(typeStops(w).map(line => [line.helper, line.gen, line.agentType])).toEqual([
      ['helper-b', T0, 'Explore'],
      ['helper-c', T0, 'Plan'],
      ['helper-d', T0, 'General-Purpose'],
    ])
    await runPing($, w, pingOf(w, 'helper-a'))
    await at(w, 285 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ☀️1')
    // to the end of the generation's window and past it: no other ping, no second line
    await at(w, 300 * SECOND)
    expect(spawned(w)).toEqual(['helper-a'])
    expect(typeStops(w)).toHaveLength(3)
  })
})

describe('agent types: the option names more', () => {
  test(
    'a helper of a listed type is pinged at the ping time and runs its whole life; one of an unlisted type gets no ping, logs agent-type, and is not counted',
    { timeoutMs: LONG, options: { agentTypes: ' Explore , Plan' } },
    async ($, on) => {
      const w = await session($, on, {
        agents: [
          row('helper-a', { type: 'general-purpose' }),
          row('helper-b', { type: 'Explore', effort: 'high' }),
          row('helper-c', { type: 'Plan' }),
          row('helper-d', { type: 'explore' }),
          row('helper-e', { type: 'code-reviewer' }),
        ],
      })
      // one tick before the ping time: nothing launched, the unlisted ones already logged
      await at(w, 265 * SECOND)
      expect(w.spawns).toEqual([])
      expect(typeStops(w).map(line => [line.helper, line.agentType])).toEqual([
        ['helper-d', 'explore'],
        ['helper-e', 'code-reviewer'],
      ])
      await at(w, 275 * SECOND - 1)
      expect(spawned(w)).toEqual(['helper-a', 'helper-b', 'helper-c'])
      expect(w.spawns.every(one => one.at === T0 + 270 * SECOND)).toBe(true)

      // the Explore helper's ping: its first request at the helper's effort, a later one ended, its report consumed
      const ping = pingOf(w, 'helper-b')
      await w.clock.advance(2 * SECOND)
      await step($, ping, 0, 'low')
      expect(w.steps.filter(one => one.agentId === ping).map(one => [one.index, one.effort])).toEqual([[0, 'high']])
      const later = await step($, ping, 1)
      expect(later.stopReason).toBe('end_turn')
      expect(w.steps.filter(one => one.agentId === ping && one.index > 0)).toEqual([])
      const ended = await report($, w, ping)
      expect(typeof ended.consumed).toBe('string')
      expect(w.reports).toEqual([])
      const pingLines = logLines(w).filter(line => line.event === 'ping' && line.helper === 'helper-b')
      expect(pingLines.map(line => [line.ping, line.outcome])).toEqual([[ping, 'reused']])
      expect(pingLines[0]?.agentType).toBeUndefined()

      await runPing($, w, pingOf(w, 'helper-a'), 0)
      await runPing($, w, pingOf(w, 'helper-c'), 0)
      await at(w, 285 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base ☀️3')
      expect(spawnsOf(w, 'helper-d')).toEqual([])
      expect(spawnsOf(w, 'helper-e')).toEqual([])
      expect(typeStops(w)).toHaveLength(2)

      // a new generation of the unlisted helper logs it again, once
      const d = w.agents.find(one => one.id === 'helper-d')
      if (d === undefined) throw new Error('no helper-d')
      d.lastRequest = { at: T0 + 290 * SECOND, model: d.lastRequest?.model ?? '', cacheTtl: '5m' }
      await at(w, 300 * SECOND)
      expect(typeStops(w).filter(line => line.helper === 'helper-d').map(line => [line.gen, line.agentType])).toEqual([
        [T0, 'explore'],
        [T0 + 290 * SECOND, 'explore'],
      ])
      await at(w, 600 * SECOND)
      expect(spawnsOf(w, 'helper-d')).toEqual([])
      expect(typeStops(w).filter(line => line.helper === 'helper-d')).toHaveLength(2)
    },
  )
})

describe('agent types: a change of the option reloads the plugin, and the next tick uses the new list', () => {
  acrossReloadWithOptions(
    'a warm helper of a type the new option no longer names is not counted, logs agent-type, and gets no ping in its next generation',
    { timeoutMs: LONG, options: { agentTypes: 'Explore' } },
    { timeoutMs: LONG },
    async ($, on, kept) => {
      const w = await session($, on, { agents: [row('helper-a'), row('helper-b', { type: 'Explore' })], kept })
      await at(w, 275 * SECOND - 1)
      expect(spawned(w)).toEqual(['helper-a', 'helper-b'])
      await runPing($, w, pingOf(w, 'helper-a'))
      await runPing($, w, pingOf(w, 'helper-b'), 0)
      await at(w, 285 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base ☀️2')
      expect(typeStops(w)).toEqual([])
      return w
    },
    async ($, on, kept) => {
      const w = await session($, on, { kept })
      await w.clock.advance(5 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base ☀️1')
      expect(typeStops(w).map(line => [line.helper, line.gen, line.agentType])).toEqual([['helper-b', T0, 'Explore']])
      // a new generation of each: the general-purpose one is pinged at its ping time, the Explore one is not
      const T1 = w.clock.now()
      for (const one of w.agents) if (one.id === 'helper-a' || one.id === 'helper-b') one.lastRequest = { at: T1, model: one.lastRequest?.model ?? '', cacheTtl: '5m' }
      await w.clock.set(T1 + 275 * SECOND)
      expect(spawned(w)).toEqual(['helper-a'])
      expect(typeStops(w).map(line => [line.helper, line.gen])).toEqual([
        ['helper-b', T0],
        ['helper-b', T1],
      ])
    },
  )
})

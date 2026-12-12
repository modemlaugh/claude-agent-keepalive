import { expect, test } from 'claude-code/testing'
import type { CoreState } from '../hooks/core'
import { LONG, T0, at, coreState, logLines, pingOf, report, row, session, spawnsOf, step } from './engine-harness'

test('one helper across waits counts a small head and blocks its third ping', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a', { type: 'restricted' })] })
  const observations = () => (coreState(w) as CoreState).calibration.unshared?.[0]?.seen ?? []
  await at(w, 275000)
  const first = pingOf(w, 'a')
  w.usage.set(first, { model: 'claude-opus-5-5', cache_read_input_tokens: 0, cache_creation_input_tokens: 100000, input_tokens: 0, output_tokens: 1 })
  await step($, first, 0)
  await report($, w, first)
  expect(observations()).toEqual([{ id: first, at: T0 + 275000, zero: true }])

  w.agents[0] = row('a', { type: 'restricted', at: T0 + 280000 })
  await at(w, 555000)
  const second = pingOf(w, 'a', 2)
  w.usage.set(second, { model: 'claude-opus-5-5', cache_read_input_tokens: 5000, cache_creation_input_tokens: 94000, input_tokens: 1000, output_tokens: 1 })
  await step($, second, 0)
  await report($, w, second)
  expect(observations()).toEqual([
    { id: first, at: T0 + 275000, zero: true },
    { id: second, at: T0 + 555000, zero: true },
  ])
  expect(logLines(w).filter(l => l.event === 'calibrate' && l.reason === 'unshared')).toEqual([])
  await at(w, 560000)
  expect((coreState(w) as CoreState).unsharedMarked).toEqual(['restricted'])
  expect(logLines(w).filter(l => l.event === 'calibrate' && l.reason === 'unshared')).toMatchObject([{ agentType: 'restricted', at: T0 + 560000 }])

  w.agents[0] = row('a', { type: 'restricted', at: T0 + 565000 })
  await at(w, 840000)
  expect(spawnsOf(w, 'a')).toHaveLength(2)
  expect(logLines(w).filter(l => l.event === 'stop' && l.reason === 'unshared' && l.gen === T0 + 565000)).toHaveLength(1)
  expect(logLines(w).filter(l => l.event === 'calibrate' && l.reason === 'unshared')).toHaveLength(1)
})

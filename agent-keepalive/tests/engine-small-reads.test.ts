import { expect, test } from 'claude-code/testing'
import type { CoreState } from '../hooks/core'
import { LONG, T0, ZERO_READ, answer, at, callsOf, coreState, emptyReply, logLines, row, session } from './engine-harness'

// a ping that read 5% of its prefix: a small head that another request left.
const SMALL_HEAD = { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 5000, cache_creation_input_tokens: 94000 }

test('one helper across waits counts a small head and blocks its third ping', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('a', { type: 'restricted' })] })
  const observations = () => (coreState(w) as CoreState).calibration.unshared?.[0]?.seen ?? []
  answer(w, 'a', emptyReply(ZERO_READ), emptyReply(SMALL_HEAD))
  await at(w, 275000)
  expect(observations()).toEqual([{ id: 'a@1270000', at: T0 + 270000, zero: true }])

  w.agents[0] = row('a', { type: 'restricted', at: T0 + 280000 })
  await at(w, 550000)
  expect(observations()).toEqual([
    { id: 'a@1270000', at: T0 + 270000, zero: true },
    { id: 'a@1550000', at: T0 + 550000, zero: true },
  ])
  expect(logLines(w).filter(l => l.event === 'calibrate' && l.reason === 'unshared')).toEqual([])
  await at(w, 555000)
  expect((coreState(w) as CoreState).unsharedMarked).toEqual(['restricted'])
  expect(logLines(w).filter(l => l.event === 'calibrate' && l.reason === 'unshared')).toMatchObject([{ agentType: 'restricted', at: T0 + 555000 }])

  w.agents[0] = row('a', { type: 'restricted', at: T0 + 565000 })
  await at(w, 840000)
  expect(callsOf(w, 'a')).toHaveLength(2)
  expect(logLines(w).filter(l => l.event === 'stop' && l.reason === 'unshared' && l.gen === T0 + 565000)).toHaveLength(1)
  expect(logLines(w).filter(l => l.event === 'calibrate' && l.reason === 'unshared')).toHaveLength(1)
})

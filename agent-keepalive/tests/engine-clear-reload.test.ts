import { expect } from 'claude-code/testing'
import { ZERO_READ, acrossReload, answer, session, row, at, coreState, emptyReply, callsOf, endSession } from './engine-harness'
import type { CoreState } from '../types'
for (const [variant, adoptFirst] of [['clear', false], ['clear', true], ['clear+host-reset', false], ['resume', false]] as const) acrossReload(`copy first tick: ${variant} then reload, adoptFirst ${adoptFirst}`, { timeoutMs: 20000 }, async ($, on, kept) => {
  const w = await session($, on, { kept })
  w.project = '/A'
  await at(w, 5000)
  w.agents.push(row('h1', { type: 'reviewer' }), row('h2', { type: 'reviewer' }))
  await at(w, 10000)
  w.project = '/B' // a /cd during the session; h1 and h2 keep running
  await at(w, 15000)
  await endSession($, w, variant === 'resume' ? 'resume' : 'clear', 'session-2')
  if (variant === 'clear+host-reset') w.state.clear()
  if (adoptFirst) await at(w, 20000)
  return w
}, async ($, on, kept) => {
  const w = await session($, on, { kept, sessionId: 'session-2' })
  w.project = '/B'
  for (const id of ['h1', 'h2']) answer(w, id, emptyReply(ZERO_READ))
  await at(w, 25000)
  await at(w, 270000)
  expect(['h1', 'h2'].map(id => callsOf(w, id).length)).toEqual([1, 1])
  w.agents.push(row('h3', { type: 'reviewer' }))
  answer(w, 'h3', 'held')
  await at(w, 275000)
  const facts = (coreState(w) as CoreState).calibration.unshared
  expect(facts?.find(e => e.project === '/B' && e.type === 'reviewer')).toBeUndefined()
  expect(callsOf(w, 'h3')).toHaveLength(1)
})

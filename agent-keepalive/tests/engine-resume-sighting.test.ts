import { test, expect } from 'claude-code/testing'
import type { CoreState } from '../types'
import { acrossReload, session, row, at, coreState } from './engine-harness'
for (const request of [false, true]) for (const skip of [false, true]) acrossReload(`resume sighting request ${request} after skipped tick ${skip}`, {}, async ($, on, kept) => {
  return session($, on, { kept, agents: [] })
}, async ($, on, kept) => {
  const w = await session($, on, { kept })
  w.project = '/B'
  w.agents = [row('h', { at: request ? undefined : null })]
  if (skip) {
    w.onList = () => { throw new Error('list unavailable') }
    await at(w, 5000)
    w.onList = undefined
  }
  await at(w, skip ? 10000 : 5000)
  if (request) expect((coreState(w) as CoreState).helpers.h!.project).toBeUndefined()
  else expect((coreState(w) as CoreState).firstSeen).toEqual({ h: null })
  w.agents.push(row('later', { at: null }))
  await at(w, skip ? 15000 : 10000)
  expect((coreState(w) as CoreState).firstSeen).toEqual({ ...(request ? {} : { h: null }), later: '/B' })
})
test('fresh session first sight has no project', async ($, on) => {
  const w = await session($, on, { agents: [row('h', { at: null })] })
  w.project = '/B'
  await at(w, 5000)
  expect((coreState(w) as CoreState).firstSeen).toEqual({ h: null })
  w.sessionId = 'next-session'
  w.agents.push(row('later', { at: null }))
  await at(w, 10000)
  expect((coreState(w) as CoreState).firstSeen).toEqual({ h: null, later: '/B' })
})

for (const request of [false, true]) acrossReload(`saved state from another session is fresh request ${request}`, {}, async ($, on, kept) => {
  return session($, on, { kept, agents: [] })
}, async ($, on, kept) => {
  const w = await session($, on, { kept, sessionId: 'different-session' })
  w.project = '/B'
  w.agents = [row('h', { at: request ? undefined : null })]
  await at(w, 5000)
  if (request) expect((coreState(w) as CoreState).helpers.h!.project).toBeUndefined()
  else expect((coreState(w) as CoreState).firstSeen).toEqual({ h: null })
})

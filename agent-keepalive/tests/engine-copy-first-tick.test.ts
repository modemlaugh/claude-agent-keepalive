import { test, expect } from 'claude-code/testing'
import type { CoreState } from '../types'
import { session, row, at, coreState, endSession } from './engine-harness'

for (const request of [false, true]) for (const skip of [false, true]) test(`fresh copy first sight request ${request} skipped tick ${skip}`, async ($, on) => {
  const w = await session($, on, { agents: [row('h', { at: request ? undefined : null })] })
  w.project = '/B'
  if (skip) {
    w.onList = () => { throw new Error('list unavailable') }
    await at(w, 5000)
    w.onList = undefined
  }
  await at(w, skip ? 10000 : 5000)
  const s = coreState(w) as CoreState
  if (request) expect(s.helpers.h!.project).toBeUndefined()
  else expect(s.firstSeen).toEqual({ h: null })
  await endSession($, w, 'clear', 'next-session')
  w.agents.push(row('later', { at: null }))
  await at(w, skip ? 15000 : 10000)
  expect((coreState(w) as CoreState).firstSeen?.later).toBe('/B')
})

import { test, expect } from 'claude-code/testing'
import type { CoreState } from '../types'
import { acrossReload, session, at, row, coreState } from './engine-harness'
const state = (w: Parameters<typeof coreState>[0]) => coreState(w) as CoreState & { firstSeen?: Record<string, string | null> }
acrossReload('requestless first sight survives reload and session adoption', {}, async ($, on, kept) => {
  const w = await session($, on, { helpersAfterFirstTick: true, kept, agents: [{ ...row('h'), lastRequest: undefined }] })
  await at(w, 10000)
  expect(state(w).firstSeen).toEqual({ h: '/projects/demo' })
  return w
}, async ($, on, kept) => {
  const w = await session($, on, { kept })
  expect(state(w).firstSeen).toEqual({ h: '/projects/demo' })
  w.sessionId = 'changed-session'
  w.project = '/B'
  w.agents = [row('h')]
  await at(w, 15000)
  expect(state(w).helpers.h!.project).toBe('/projects/demo')
  expect(state(w).firstSeen).toEqual({})
})

for (const bad of [null, 7, true, 'bad', [], { h: 7 }, { h: {} }]) {
  acrossReload(`malformed firstSeen ${JSON.stringify(bad)} resumes without losing core state`, {}, async ($, on, kept) => {
    const w = await session($, on, { kept, agents: [{ ...row('h'), lastRequest: undefined }] })
    await at(w, 5000)
    const held = kept.state.get('agent-keepalive/core/')!
    kept.state.set('agent-keepalive/core/', { ...held, value: { ...(held.value as CoreState), backoffMs: 77, firstSeen: bad } })
    return w
  }, async ($, on, kept) => {
    const w = await session($, on, { kept })
    expect(state(w).backoffMs).toBe(77)
    await at(w, 10000)
    expect(state(w).firstSeen).toEqual({ h: null })
  })
}

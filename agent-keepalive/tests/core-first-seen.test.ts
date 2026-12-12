import { test, expect } from 'claude-code/testing'
import { initialState, tick, launched, stepStarted, stepFinished } from '../hooks/core'
import type { CoreState, AgentView } from '../types'
import { calibration, config, helper, T0, DUE, REUSED, REWRITTEN } from './core-fixtures'
const cfg = config()
const run = (s: CoreState, agents: AgentView[], project?: string, now = T0) => tick(s, { agents, project, now, config: cfg, depthLimit: 5 })
const bare = { ...helper('h', T0), lastRequest: undefined }
const sightings = (s: CoreState) => (s as CoreState & { firstSeen?: Record<string, string | null> }).firstSeen
for (const project of ['/A', undefined]) for (const usage of [REUSED, REWRITTEN]) {
  test(`requestless first sight ${project}, read ${JSON.stringify(usage)}: provenance reaches result`, () => {
    const first = run(initialState('s', calibration()), [bare], project).state
    expect(sightings(first)).toEqual({ h: project ?? null })
    const t = run(first, [helper('h', T0)], '/B', T0 + DUE)
    expect(t.state.helpers.h!.project).toBe(project)
    expect(sightings(t.state)).toEqual({})
    let s = launched(t.state, { key: t.launches[0]!.key, pingId: 'p', at: T0 + DUE, config: cfg }).state
    s = stepStarted(s, { pingId: 'p', index: 0, at: T0 + DUE }).state
    s = stepFinished(s, { pingId: 'p', index: 0, at: T0 + DUE + 1, usage, serverToolUses: 0, config: cfg }).state
    expect(s.calibration.unshared ?? []).toEqual([])
  })
}
for (const status of ['completed', 'failed', 'killed', 'gone'] as const) test(`first sight removed when ${status}`, () => {
  const s = run(initialState('s', calibration()), [bare], '/A').state
  expect(sightings(s)).toEqual({ h: '/A' })
  expect(sightings(run(s, status === 'gone' ? [] : [{ ...bare, status }], '/B').state)).toEqual({})
})
for (const bad of [null, 7, true, 'bad', [], { h: 7 }, { h: {} }]) test(`malformed firstSeen ${JSON.stringify(bad)} counts as missing`, () => {
  const s = { ...initialState('s', calibration()), firstSeen: bad } as unknown as CoreState
  const t = run(s, [bare], '/B').state
  expect(sightings(t)).toEqual({ h: '/B' })
  expect(run(t, [helper('h', T0)], '/C').state.helpers.h!.project).toBe('/B')
})

import { test, expect } from 'claude-code/testing'
import { initialState, tick } from '../hooks/core'
import type { TickInput } from '../types'
import { helper, config, T0 } from './core-fixtures'
const cfg = config()
for (const request of [false, true]) test(`copy first sight with request ${request}`, () => {
  const agents = [{ ...helper('h', T0), lastRequest: request ? helper('h', T0).lastRequest : undefined }]
  const input = { now: T0, agents, project: '/B', depthLimit: 5, config: cfg, firstTick: true } as TickInput
  const first = tick(initialState('s'), input).state
  if (request) expect(first.helpers.h!.project).toBeUndefined()
  else expect(first.firstSeen).toEqual({ h: null })
  const later = tick(first, { ...input, firstTick: undefined, agents: [...agents, helper('new', T0)] } as TickInput).state
  expect(later.helpers.new!.project).toBe('/B')
})
for (const project of ['/A', undefined]) for (const request of [false, true]) test(`resume retains known ${project} request ${request}`, () => {
  const agents = [{ ...helper('h', T0), lastRequest: request ? helper('h', T0).lastRequest : undefined }]
  const input = { now: T0, agents, project, depthLimit: 5, config: cfg }
  const known = tick(initialState('s'), input).state
  const resumed = tick(known, { ...input, project: '/B', firstTick: true } as TickInput).state
  if (request) expect(resumed.helpers.h!.project).toBe(project)
  else expect(resumed.firstSeen).toEqual({ h: project ?? null })
})

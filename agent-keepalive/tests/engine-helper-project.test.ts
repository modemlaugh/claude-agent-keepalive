// through the wiring: a helper's pings count only in the project the core
// first saw it in (docs/design.md, Calibration, "Unshared agent types").
import { test, expect } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import { ZERO_READ, answer, session, at, row, coreState, emptyReply, logOf, callsOf, LONG, SESSION, T0 } from './engine-harness'
import type { World } from './engine-harness'

const state = (w: World) => coreState(w) as CoreState
const typeLines = (w: World) => logOf(w, w.sessionId).filter((l: LogRecord) => l.event === 'calibrate' && (l.agentType !== undefined || l.reason === 'unshared' || l.reason === 'unshared-end')).map((l: LogRecord) => [l.at, l.reason, l.agentType])

test('two helpers seen before a /cd: their zero-read pings after it mark nothing; a helper started after it is pinged', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('h1', { type: 'reviewer' }), row('h2', { type: 'reviewer' })] })
  await at(w, 10000)
  expect(state(w).helpers.h1!.project).toBe('/projects/demo')
  w.project = '/projects/demo-2'
  await at(w, 15000)
  for (const id of ['h1', 'h2']) answer(w, id, emptyReply(ZERO_READ))
  await at(w, 270000)
  expect(logOf(w, SESSION).filter((l: LogRecord) => l.event === 'ping').map((l: LogRecord) => l.outcome)).toEqual(['rewritten', 'rewritten'])
  expect(state(w).calibration.unshared ?? []).toEqual([])
  // a helper of the new project's reviewer, started after the move
  w.agents.push(row('h3', { type: 'reviewer', at: T0 + 280000 }))
  await at(w, 550000)
  expect(callsOf(w, 'h3')).toHaveLength(1)
  expect(typeLines(w)).toEqual([])
})

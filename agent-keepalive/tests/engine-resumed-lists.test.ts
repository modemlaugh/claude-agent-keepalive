// through the wiring, lists resumed with the core's state: a resumed
// `unsharedMarked` that is not a list of strings counts as empty
// (docs/design.md, Calibration, "Unshared agent types"): the ticks go on, log
// each marked type once, and ping. A resumed `calibration.unshared` that is
// malformed, after a session start in the same copy whose store read failed,
// reaches a ping's result before the next tick: the result still counts.
import { test, expect } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import { initialState } from '../hooks/core'
import { calibration } from './core-fixtures'
import { session, answer, at, row, callsOf, coreState, logOf, release, startAgain, SESSION, T0 } from './engine-harness'
import type { Kept, World } from './engine-harness'

const state = (w: World) => coreState(w) as CoreState
const typeLines = (w: World) => logOf(w, w.sessionId).filter((l: LogRecord) => l.event === 'calibrate' && (l.agentType !== undefined || l.reason === 'unshared' || l.reason === 'unshared-end')).map((l: LogRecord) => [l.at, l.reason, l.agentType])

const MARKS = calibration({ unshared: [{ project: '/projects/demo', type: 'x', seen: [{ id: 'a', at: T0, zero: true }, { id: 'b', at: T0, zero: true }] }] })
function resumed(unsharedMarked: unknown): Kept {
  const value = { ...initialState(SESSION, MARKS), project: '/projects/demo', unsharedMarked }
  return { state: new Map([['agent-keepalive/core/', { value, version: 1 }]]), files: new Map(), store: new Map([['calibration-from', MARKS]]), agents: [], now: null }
}

for (const bad of [{}, 7, true, 'x', [1], ['x', 2]] as unknown[]) {
  test(`a resumed unsharedMarked of ${JSON.stringify(bad)} counts as empty: the ticks go on, log each marked type once, and ping`, async ($, on) => {
    const w = await session($, on, { kept: resumed(bad), agents: [row('h')] })
    expect(state(w).unsharedMarked).toEqual(bad)
    await at(w, 270000)
    expect(state(w).lastTickAt).toBe(T0 + 270000)
    expect(callsOf(w, 'h')).toHaveLength(1)
    expect(typeLines(w)).toEqual([[T0 + 5000, 'unshared', 'x']])
    expect(state(w).unsharedMarked).toEqual(['x'])
  })
}

test('a resumed unsharedMarked that lists the marked type is kept: no line repeats, and the ticks ping', async ($, on) => {
  const w = await session($, on, { kept: resumed(['x']), agents: [row('h')] })
  await at(w, 270000)
  expect(callsOf(w, 'h')).toHaveLength(1)
  expect(typeLines(w)).toEqual([])
})

// the plugin's store, whose first read fails: the read at a session's start
class FailsFirstRead<K, V> extends Map<K, V> {
  failed = false
  override has(key: K): boolean {
    if (!this.failed) {
      this.failed = true
      throw new Error('store unavailable')
    }
    return super.has(key)
  }
}

for (const bad of [{}, [null], [{ project: '/projects/demo', type: 'x', seen: null }], undefined, []] as unknown[]) {
  test(`a calibration list ${JSON.stringify(bad)} read again by a session start in the same copy, the store read failing: a ping's result before the next tick counts`, async ($, on) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('h', { type: 'x' })] })
    answer(w, 'h', 'held')
    await at(w, 270000)
    expect(Object.keys(state(w).pings)).toEqual(['h@1270000'])
    const key = 'agent-keepalive/core/'
    const standing = w.state.get(key)!
    const value = JSON.parse(JSON.stringify(standing.value)) as CoreState
    ;(value.calibration as { unshared?: unknown }).unshared = bad
    w.state.set(key, { value, version: standing.version })
    const store = new FailsFirstRead<string, unknown>()
    for (const [k, v] of w.store) store.set(k, v)
    w.store = store
    await startAgain($)
    expect(store.failed).toBe(true)
    expect(state(w).calibration.unshared).toEqual(bad)
    await release(w, 'h')
    await at(w, 280000)
    expect(logOf(w, SESSION).filter((l: LogRecord) => l.event === 'ping' && l.ping === 'h@1270000').map((l: LogRecord) => [l.outcome, l.reason])).toEqual([['reused', undefined]])
    expect(state(w).calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'h@1270000', at: T0 + 270000, zero: false }] }])
  })
}

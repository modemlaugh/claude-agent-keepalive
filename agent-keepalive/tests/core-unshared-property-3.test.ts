import { expect, test } from 'claude-code/testing'
import { mergeUnshared } from '../hooks/core'
import { config, unsharedReference, unsharedRandom } from './core-fixtures'

test('complete field kinds and string edges, seed 59301', () => {
  const rnd = unsharedRandom(59301)
  const strings = ['', ' ', ' x', 'x ', 'x y', 'X', 'x', '雪', 'é', '__proto__']
  const values: unknown[] = [...strings, -1, 0, .5, Number.MAX_VALUE, NaN, Infinity, -Infinity, true, false, null, undefined, {}, [], ['x']]
  const cfg = config({ unsharedForgetMs: Number.MAX_VALUE })
  for (const field of ['type', 'id', 'at', 'zero', 'seen'] as const) for (const value of values) {
    const obs = { id: strings[1 + Math.floor(rnd() * (strings.length - 1))]!, at: .5, zero: rnd() < .5 }
    const entry = { project: '/projects/demo', type: strings[Math.floor(rnd() * strings.length)]!, seen: [obs] }
    if (field === 'type' || field === 'seen') Object.assign(entry, { [field]: value })
    else Object.assign(obs, { [field]: value })
    const input = [entry]
    expect(mergeUnshared(input as never, [], { now: 0, config: cfg }), `seed 59301 field ${field} value ${String(value)}`).toEqual(unsharedReference([input], 0, cfg))
  }
})

import { stepFinished } from '../hooks/core'
import { fresh, T0, REUSED, REWRITTEN } from './core-fixtures'

test('string identity and ordering at merge and result insertion, seed 59303, 144 pairs', () => {
  const rnd = unsharedRandom(59303)
  const strings = [' ', ' x', 'x ', 'x y', 'X', 'x', '雪', 'é', '__proto__', 'aA', 'Aa', '_']
  const cfg = config()
  for (const a of strings) for (const b of strings) {
    const type = strings[Math.floor(rnd() * strings.length)]!
    const seen = [a, b].map(id => ({ id, at: T0 + 1000, zero: strings.indexOf(id) % 2 === 0 }))
    const input = seen.map(o => ({ project: '/projects/demo', type, seen: [o] }))
    expect(mergeUnshared(input.slice(0, 1), input.slice(1), { now: T0 + 1000, config: cfg }), `seed 59303 merge ${a}/${b}`).toEqual(unsharedReference([input], T0 + 1000, cfg))
    let state = fresh(undefined, cfg)
    const expected: unknown[] = []
    for (const observation of seen) {
      state.helpers.h = { id: 'h', type, gen: T0, base: T0, spent: 0, pings: 0, launchFailures: 0, warm: false, logged: [] }
      state.pings.k = { project: '/projects/demo', helperProject: '/projects/demo', key: 'k', helperId: 'h', type, pingId: observation.id, gen: T0, base: T0, launchAt: T0, requestAt: T0, latenessMs: 0, measured: false, logged: false }
      state = stepFinished(state, { pingId: observation.id, index: 0, at: observation.at, usage: observation.zero ? REWRITTEN : REUSED, serverToolUses: 0, config: cfg }).state
      expected.push({ project: '/projects/demo', type, seen: [observation] })
      expect(state.calibration.unshared, `seed 59303 insertion ${a}/${b}`).toEqual(unsharedReference([expected], T0 + 1000, cfg))
    }
  }
})

import { expect, test } from 'claude-code/testing'
import { mergeUnshared, stepFinished, tick, warmCount } from '../hooks/core'
import type { Config, UnsharedEntry, UnsharedObservation } from '../hooks/core'
import { config, fresh, helper, REUSED, REWRITTEN, UNCACHED, PARTLY_SMALL, T0, DUE } from './core-fixtures'

// The reference accepts only the fields described by the frozen interface.
test('unshared value-domain reference, seed 48271', () => {
  const cfg = config({ maxUnsharedPings: 3, unsharedForgetMs: 100 })
  const observation = (id: unknown, at: unknown, zero: unknown) => ({ id, at, zero })
  for (const empty of [undefined, null, false, 'list', 7, {}, [], [{ project: '/projects/demo', type: '', seen: [] }]]) {
    expect(mergeUnshared(empty as never, empty as never, { now: 0, config: cfg }), 'seed 48271: empty or malformed list').toEqual([])
  }
  const ids: unknown[] = ['', ' ', 'z', 'aaa', 0, null, undefined, false, {}, []]
  const times: unknown[] = [-100, 0, 99, 100, 100.5, 101, 200, 201, '100', null, NaN, Infinity, -Infinity, true, undefined, {}, []]
  const zeros: unknown[] = [true, false, 0, 1, 'true', null, undefined, {}, []]
  for (const now of [0, 200]) for (const id of ids) for (const at of times) for (const zero of zeros) {
    const valid = typeof id === 'string' && id.length > 0 && typeof at === 'number' && Number.isFinite(at) && typeof zero === 'boolean' && now - at <= 100
    for (const type of ['', 'aaa', 'z', '__proto__']) {
      const entry = { project: '/projects/demo', type, seen: [observation(id, at, zero)] }
      expect(mergeUnshared([entry] as never, [], { now, config: cfg }), `seed 48271 now ${now}: ${type}/${String(id)}/${String(at)}/${String(zero)}`).toEqual(valid ? [entry] : [])
    }
  }
})

// Union facts first, remove expired facts, and select the greatest ordered K.
// Conflicting payloads for one id are excluded: an id denotes one result.
function reference(lists: unknown[], now: number, cfg: Config): UnsharedEntry[] {
  const facts: { project: string; type: string; observation: UnsharedObservation }[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (entry === null || typeof entry !== 'object' || typeof entry.project !== 'string' || typeof entry.type !== 'string' || !Array.isArray(entry.seen)) continue
      for (const o of entry.seen) {
        if (o === null || typeof o !== 'object' || typeof o.id !== 'string' || o.id.length === 0 || typeof o.at !== 'number' || !Number.isFinite(o.at) || typeof o.zero !== 'boolean') continue
        if (o.at < now - cfg.unsharedForgetMs) continue
        if (!facts.some(f => f.project === entry.project && f.type === entry.type && f.observation.id === o.id)) facts.push({ project: entry.project, type: entry.type, observation: { id: o.id, at: o.at, zero: o.zero } })
      }
    }
  }
  const keys = facts.map(f => [f.project, f.type] as const).filter((key, i, all) => all.findIndex(k => k[0] === key[0] && k[1] === key[1]) === i)
  keys.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
  return keys.map(([project, type]) => {
    const observations = facts.filter(f => f.project === project && f.type === type).map(f => f.observation)
    observations.sort((a, b) => a.at === b.at ? (a.id === b.id ? 0 : a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1)
    return { project, type, seen: observations.slice(Math.max(0, observations.length - cfg.maxUnsharedPings)) }
  })
}
function random(seed: number) {
  let state = seed
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296 }
}
const marked = (entries: UnsharedEntry[], type: string | undefined, cfg: Config) => type !== undefined && entries.some(e => e.type === type && e.seen.length === cfg.maxUnsharedPings && e.seen.every(o => o.zero))

test('merge reference with malformed containers, duplicates, expiry and permutations: seed 48272, 2400 cases', () => {
  const rnd = random(48272)
  const choose = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!
  const fixed = ['z', 'aaa', 'Z', 'A', '', '__proto__'].map(type => ({ project: '/projects/demo', type, seen: [{ id: 'fact', at: 200, zero: true }] }))
  expect(mergeUnshared(fixed, [], { now: 200, config: config() }), 'seed 48272: case-sensitive type order').toEqual(reference([fixed], 200, config()))
  for (let n = 0; n < 2400; n++) {
    const cfg = config({ maxUnsharedPings: 1 + n % 4, unsharedForgetMs: 100 })
    const pool = [{ id: 'z', at: 200, zero: false }, { id: 'aaa', at: 100, zero: true }, ...Array.from({ length: 16 }, (_, i) => ({ id: choose<unknown>(['z', 'aaa', 'b', `fact-${i}`, '', null, false, 1]), at: choose<unknown>([99, 100, 101, 200, 201, '100', null, NaN, Infinity, false]), zero: choose<unknown>([true, false, 0, 1, 'false', null]) }))]
    // Give valid ids a single payload in this case, including duplicates across types.
    const unique = new Map<unknown, typeof pool[number]>()
    for (const o of pool) if (!unique.has(o.id)) unique.set(o.id, o)
    const list = (): unknown => choose<unknown>([undefined, null, 3, 'list', {}, Array.from({ length: 9 }, () => choose<unknown>([null, 1, 'entry', { project: '/projects/demo', type: choose<unknown>(['', 'aaa', 'z', '__proto__', 'A', 'Z', 0, null]), seen: choose<unknown>([null, {}, 'seen', [...unique.values()].filter(() => rnd() < .7)]) }]))])
    const a = list(), b = list(), c = list()
    const join = (x: unknown, y: unknown) => mergeUnshared(x as never, y as never, { now: 200, config: cfg })
    const before = JSON.stringify([a, b, c])
    expect(join(a, b), `seed 48272 case ${n}: reference`).toEqual(reference([a, b], 200, cfg))
    expect(join(a, b), `seed 48272 case ${n}: commute`).toEqual(join(b, a))
    expect(join(join(a, b), c), `seed 48272 case ${n}: associate`).toEqual(join(a, join(b, c)))
    expect(join(a, a), `seed 48272 case ${n}: idempotent`).toEqual(join(a, undefined))
    expect(JSON.stringify([a, b, c]), `seed 48272 case ${n}: unchanged`).toBe(before)
  }
})

test('result insertion and exact calibrate transitions before merge: seed 48273, 800 schedules', { timeoutMs: 20_000 }, () => {
  const rnd = random(48273)
  for (let n = 0; n < 800; n++) {
    const cfg = config({ maxUnsharedPings: 1 + n % 3 })
    let state = fresh(undefined, cfg)
    let expected: UnsharedEntry[] = []
    let lastMarked: string[] = []
    for (let i = 0; i < 15; i++) {
      const types = ['', 'aaa', 'z', undefined, 'A', 'Z']
      const type = types[i < 3 ? Math.floor(n / 3) % types.length : Math.floor(rnd() * types.length)]
      const id = ['z', 'aaa', 'bb', 'a', 'zzzz', 'b', 'x', 'ccc', 'd', 'ee', 'f', 'gg', 'h', 'ii', 'j'][i]!
      // The first three always exercise reuse -> zero -> zero, even at K=2.
      const outcome = i < 3 ? (i === 0 ? 0 : 1) : Math.floor(rnd() * 4)
      const current = i < 3 || rnd() < .7
      const departed = i >= 3 && rnd() < .2
      const late = i >= 3 && rnd() < .3
      const at = T0 + DUE + (late ? 26000 : 2000) + (i < 3 ? i * 100 : Math.floor(rnd() * 4) * 100)
      state.helpers = {}
      if (!departed) state.helpers.h = { id: 'h', type, gen: current ? T0 : T0 + 1, base: T0, spent: 0, pings: 0, launchFailures: 0, warm: false, logged: [] }
      state.pings = { k: { project: '/projects/demo', helperProject: '/projects/demo', key: 'k', helperId: 'h', type, pingId: id, gen: T0, base: T0, launchAt: T0 + DUE, requestAt: T0 + DUE + (late ? 25001 : 1000), latenessMs: 0, measured: false, logged: false } }
      if (type !== undefined && (outcome === 0 || (outcome === 1 && current && !departed && !late))) expected = reference([expected, [{ project: '/projects/demo', type, seen: [{ id, at, zero: outcome === 1 }] }]], at, cfg)
      const args = { pingId: id, index: 0, at, usage: [REUSED, REWRITTEN, UNCACHED, PARTLY_SMALL][outcome]!, serverToolUses: 0, config: cfg }
      const result = stepFinished(state, args)
      state = result.state
      expect(state.calibration.unshared ?? [], `seed 48273 schedule ${n}/${i}: insertion`).toEqual(expected)
      const logs = result.logs.filter(l => l.event === 'calibrate' && l.reason === 'unshared')
      expect(logs, `seed 48273 schedule ${n}/${i}: results log no transition`).toEqual([])
      const markedNow = expected.filter(e => e.project === state.project && e.seen.length === cfg.maxUnsharedPings && e.seen.every(o => o.zero)).map(e => e.type).sort()
      const transitions = [...new Set([...lastMarked, ...markedNow])].sort().filter(type => lastMarked.includes(type) !== markedNow.includes(type)).map(type => ({ type, reason: markedNow.includes(type) ? 'unshared' : 'unshared-end', at, fromMs: state.calibration.pingAfterMs, pingAfterMs: state.calibration.pingAfterMs }))
      const checked = tick(state, { now: at, agents: [], depthLimit: 5, config: cfg })
      expect(checked.logs.filter(l => l.agentType !== undefined).map(l => ({ type: l.agentType, reason: l.reason, at: l.at, fromMs: l.fromMs, pingAfterMs: l.pingAfterMs })), `seed 48273 schedule ${n}/${i}: tick transitions`).toEqual(transitions)
      lastMarked = markedNow
      state.unsharedMarked = checked.state.unsharedMarked
      const duplicate = stepFinished(state, args)
      expect(duplicate.state.calibration.unshared ?? [], `seed 48273 schedule ${n}/${i}: duplicate`).toEqual(expected)
      expect(duplicate.logs.filter(l => l.reason === 'unshared')).toEqual([])
    }
  }
})

test('eligibility and warm status isolate every type: seed 48274, 200 cases', () => {
  const rnd = random(48274)
  for (let n = 0; n < 200; n++) {
    const cfg = config()
    const state = fresh(undefined, cfg)
    const types = ['', 'aaa', 'z', '__proto__', undefined, 'A', 'Z']
    const entries = types.filter((t): t is string => t !== undefined).map(type => ({ project: '/projects/demo', type, seen: [{ id: 'a', at: T0, zero: true }, { id: 'z', at: T0, zero: rnd() < .5 }] }))
    state.calibration.unshared = entries
    for (const [i, type] of types.entries()) {
      const id = `h${i}`, now = T0 + DUE
      const row = { ...helper(id, T0, { status: 'waiting' }), type }
      state.helpers[id] = { id, type, gen: T0, base: T0, spent: 0, pings: 0, launchFailures: 0, warm: true, logged: [] }
      const excluded = marked(entries, type, cfg)
      expect(warmCount(state, { now, agents: [row], config: cfg }), `seed 48274 case ${n}/${i}: status`).toBe(excluded ? 0 : 1)
      const out = tick(state, { now, agents: [row], config: cfg, depthLimit: 5 })
      expect(out.launches.length, `seed 48274 case ${n}/${i}: eligible`).toBe(excluded ? 0 : 1)
      expect(out.logs.filter(l => l.event === 'stop' && l.reason === 'unshared').length).toBe(excluded ? 1 : 0)
    }
  }
})

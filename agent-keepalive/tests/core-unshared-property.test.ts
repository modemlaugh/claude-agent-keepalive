import { test, expect } from 'claude-code/testing'
import { DEFAULT_CONFIG, mergeUnshared } from '../hooks/core'

test('observation join laws and oracle across expiry, seed 11, 4000 schedules', () => {
  const config = DEFAULT_CONFIG
  const now = config.unsharedForgetMs + 100
  let seed = 11
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
  const m = (a: any, b: any) => mergeUnshared(a, b, { now, config })
  const oracle = (lists: any[]) => {
    const types = new Map<string, Map<string, any>>()
    for (const list of lists) for (const e of list) for (const o of e.seen) {
      if (now - o.at > config.unsharedForgetMs) continue
      if (!types.has(e.type)) types.set(e.type, new Map())
      types.get(e.type)!.set(o.id, o)
    }
    return [...types].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([type, obs]) => ({ type, seen: [...obs.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(-config.maxUnsharedPings) }))
  }
  const old = [{ type: 'x', seen: [{ id: 'old-zero', at: 99, zero: true }] }]
  const fresh = [{ type: 'x', seen: [{ id: 'fresh-zero', at: now, zero: true }] }]
  expect(m(m(old, []), fresh)).toEqual(m(old, m([], fresh)))
  for (let schedule = 0; schedule < 4000; schedule++) {
    const pool = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, at: [99, 100, 101, now][Math.floor(rnd() * 4)], zero: rnd() < .6 }))
    const list = () => ['a', 'z'].map(type => ({ type, seen: pool.filter(() => rnd() < .35) }))
    const a = list(), b = list(), c = list()
    const before = JSON.stringify([a, b, c])
    const check = (actual: unknown, expected: unknown, rule: string) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`seed 11 schedule ${schedule}: ${rule}`)
    }
    check(m(a, b), oracle([a, b]), 'oracle and canonical order')
    check(m(a, b), m(b, a), 'commutativity')
    check(m(m(a, b), c), m(a, m(b, c)), 'associativity')
    check(m(a, a), m(a, []), 'normalized idempotence')
    check(JSON.stringify([a, b, c]), before, 'purity')
  }
})

import { stepFinished } from '../hooks/core'
import type { UnsharedEntry } from '../hooks/core'
import { T0, DUE, fresh, helper, tickAt, config as makeConfig, REUSED, REWRITTEN } from './core-fixtures'

test('core deliveries and random session joins match result oracle, seed 28, 2000 schedules', () => {
  let seed = 28
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
  for (let schedule = 0; schedule < 2000; schedule++) {
    const cfg = makeConfig({ maxUnsharedPings: 1 + Math.floor(rnd() * 3) })
    const sessions: UnsharedEntry[][] = [[], [], []]
    const expected = new Map<string, { id: string; at: number; zero: boolean }[]>()
    for (let i = 0; i < 6; i++) {
      const id = `p${i}`, type = rnd() < .5 ? 'a' : 'z'
      const zero = rnd() < .6, current = rnd() < .7, late = rnd() < .25, departed = rnd() < .2
      const slot = Math.floor(rnd() * 3)
      // Construct a pending first result, as the diagnosis model does. This
      // keeps thousands of schedules cheap while running the real result path.
      const requestAt = T0 + DUE + (late ? 25001 : 1000)
      const at = requestAt + Math.floor(rnd() * 1000)
      let state = fresh(undefined, cfg)
      if (!departed) state.helpers.h = {
        id: 'h', type, gen: current ? T0 : T0 + 1, base: T0,
        spent: 0, pings: 0, launchFailures: 0, warm: false, logged: [],
      }
      state.pings.k = {
        key: 'k', helperId: 'h', pingId: id, type, gen: T0, base: T0,
        launchAt: T0 + DUE, requestAt, latenessMs: 0, measured: false, logged: false,
      }
      state.calibration.unshared = sessions[slot]!
      const args = { pingId: id, index: 0, at, usage: zero ? REWRITTEN : REUSED, serverToolUses: 0, config: cfg }
      state = stepFinished(state, args).state
      if (rnd() < .5) state = stepFinished(state, args).state
      sessions[slot] = state.calibration.unshared ?? []
      const names = sessions[slot]!.map(e => e.type)
      if (JSON.stringify(names) !== JSON.stringify([...names].sort())) throw new Error(`seed 28 schedule ${schedule}: core canonical order`)
      if (!zero || (current && !departed && !late)) {
        const obs = expected.get(type) ?? []
        obs.push({ id, at, zero }); expected.set(type, obs)
      }
    }
    const now = T0 + DUE + 30000
    const order = [0, 1, 2].sort(() => rnd() - .5)
    let joined: UnsharedEntry[] = []
    for (const slot of order) joined = mergeUnshared(joined, sessions[slot], { now, config: cfg })
    const oracle = [...expected].sort(([a], [b]) => a < b ? -1 : 1).map(([type, obs]) => ({ type, seen: obs.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)).slice(-cfg.maxUnsharedPings) }))
    expect(joined, `seed 28 schedule ${schedule}`).toEqual(oracle)
    for (const entry of oracle) {
      const marked = entry.seen.length === cfg.maxUnsharedPings && entry.seen.every(o => o.zero)
      const state = fresh({ pingAfterMs: DUE, delays: [], lateness: [], unshared: joined }, cfg)
      const t = tickAt(state, now, [{ ...helper('next', now), type: entry.type }], cfg)
      expect(t.logs.some(l => l.reason === 'unshared'), `seed 28 schedule ${schedule} mark`).toBe(marked)
      const latest = entry.seen.at(-1)!.at
      expect(mergeUnshared([entry], [], { now: latest + cfg.unsharedForgetMs, config: cfg })).toHaveLength(1)
      expect(mergeUnshared([entry], [], { now: latest + cfg.unsharedForgetMs + 1, config: cfg })).toEqual([])
    }
  }
})

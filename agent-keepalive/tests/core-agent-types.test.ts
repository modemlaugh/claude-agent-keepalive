// docs/design.md, "Eligibility" (rule 6, and the order of the rules), "Agent
// types", "The log" (the `agent-type` reason and the `agentType` field) and
// "Edge cases" (warmCount). the values are generated from a fixed seed and
// compared with a small reference model written from the design's words; a
// failure names its seed, its case and the case itself.
import { describe, expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG, launched, warmCount } from '../hooks/core'
import type { AgentStatus, AgentView, Config, CoreState, LogRecord, Ttl } from '../hooks/core'
import { DUE, MODEL, REUSED, SESSION, T0, config, forCases, fresh, helper, lines, measure, one, tickAt } from './core-fixtures'
import type { Random } from './core-fixtures'

// -- the reference model, from the design's words --

/** rule 6: a helper is held when its view has a `type` that `config.agentTypes` does not hold, compared exactly */
const isHeldByType = (agentTypes: readonly string[], type: string | undefined): boolean =>
  type !== undefined && !agentTypes.some(listed => listed === type)

/** rules 1 to 3, silent: not running or waiting, or no five-minute last request */
const isSilent = (status: AgentStatus, ttl: Ttl | null): boolean => !(status === 'running' || status === 'waiting') || ttl !== '5m'

// -- the values --

// names of agent types: the default one and others, names that differ from them by case only, names
// of an object's own properties, names outside ASCII, names with spaces around or inside, and empty.
const NAMES = [
  'general-purpose',
  'General-Purpose',
  'GENERAL-PURPOSE',
  'Explore',
  'explore',
  'EXPLORE',
  'Plan',
  'code-reviewer',
  'statusline-setup',
  'fork',
  '__proto__',
  'constructor',
  'toString',
  'hasOwnProperty',
  'valueOf',
  'Ébauche',
  'ébauche',
  'エージェント',
  'агент',
  'Агент',
  ' Explore',
  'Explore ',
  'my agent',
  '',
] as const

/** a list of agent types for `config.agentTypes`: general-purpose among some others, in any order, at times a repeat */
function listOf(r: Random): string[] {
  const out = ['general-purpose']
  const n = r.int(5)
  for (let i = 0; i < n; i++) out.push(r.pick(NAMES.filter(name => name !== '')))
  // general-purpose at any place in the list
  const at = r.int(out.length)
  ;[out[0], out[at]] = [out[at]!, out[0]!]
  return out
}

/** a helper's type: one of the list's, one of the other names, or none */
function typeOf(r: Random, listed: readonly string[]): string | undefined {
  const roll = r.next()
  if (roll < 0.15) return undefined
  if (roll < 0.5) return r.pick(listed)
  return r.pick(NAMES)
}

const withTypes = (agentTypes: readonly string[], over: Partial<Config> = {}): Config => config({ ...over, agentTypes: [...agentTypes] })

/** every type in the case, with general-purpose: a config that holds no helper by rule 6 */
const allOf = (types: readonly (string | undefined)[]): string[] => ['general-purpose', ...types.filter((t): t is string => t !== undefined)]

const ofHelper = (logs: readonly LogRecord[], id: string): LogRecord[] => logs.filter(line => line.helper === id)

/** the stop line of rule 6, as the design gives it, for a helper with no spend and no tool in progress */
const typeLine = (id: string, at: number, gen: number, agentType: string): LogRecord => ({
  v: 1,
  at,
  event: 'stop',
  session: SESSION,
  helper: id,
  gen,
  model: MODEL,
  ttl: '5m',
  reason: 'agent-type',
  spent: 0,
  agentType,
})

const PROPERTY_NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']

/** the kinds of value a helper's type is, against the list: what the generated cases must cover */
function kindsOf(agentTypes: readonly string[], type: string | undefined): string[] {
  if (type === undefined) return ['no type']
  const side = isHeldByType(agentTypes, type) ? 'held' : 'listed'
  const kinds = [side]
  if (PROPERTY_NAMES.includes(type)) kinds.push(`${side}: an object's property name`)
  if (/[^\x00-\x7f]/.test(type)) kinds.push(`${side}: outside ASCII`)
  if (type !== type.trim()) kinds.push(`${side}: spaces around`)
  if (side === 'held' && agentTypes.some(listed => listed.toLowerCase() === type.toLowerCase())) kinds.push('held: a listed name in another case')
  return kinds
}

const ALL_KINDS = [
  'no type',
  'held',
  'listed',
  "held: an object's property name",
  "listed: an object's property name",
  'held: outside ASCII',
  'listed: outside ASCII',
  'held: spaces around',
  'held: a listed name in another case',
]

/** only a rule-6 stop line carries `agentType` */
function expectAgentTypeOnlyOnItsLine(logs: readonly LogRecord[]) {
  for (const line of logs) if (line.reason !== 'agent-type') expect(line.agentType, JSON.stringify(line)).toBeUndefined()
}

// -- the tests --

describe('Agent types: the default config', () => {
  test('DEFAULT_CONFIG.agentTypes is ["general-purpose"]', () => {
    expect(DEFAULT_CONFIG.agentTypes).toEqual(['general-purpose'])
  })

  test('with the default config, a helper of another type is not pinged, and one of general-purpose or of no type is', () => {
    const agents = [
      helper('helper-a', T0, { type: 'general-purpose' }),
      helper('helper-b', T0, { type: 'Explore' }),
      helper('helper-c', T0),
    ]
    const t = tickAt(fresh(), T0 + DUE, agents)
    expect(t.launches.map(l => l.helperId)).toEqual(['helper-a', 'helper-c'])
    expect(lines(t.logs, 'stop', 'agent-type')).toEqual([typeLine('helper-b', T0 + DUE, T0, 'Explore')])
  })
})

describe('Eligibility rule 6, at the tick (generated)', () => {
  const SEED = 0x6a7e_0006
  const COUNT = 400
  type Case = {
    agentTypes: string[]
    helpers: { id: string; type?: string; status: AgentStatus; ttl: Ttl | null }[]
  }
  const make = (r: Random): Case => {
    const agentTypes = listOf(r)
    const n = 1 + r.int(6)
    const helpers: Case['helpers'] = []
    for (let i = 0; i < n; i++) {
      const type = typeOf(r, agentTypes)
      // mostly a helper that rules 1 to 3 let through; at times one they hold, silent
      const status: AgentStatus = r.chance(0.8) ? r.pick(['running', 'waiting'] as const) : r.pick(['pending', 'idle'] as const)
      const ttl: Ttl | null = r.chance(0.85) ? '5m' : r.pick(['1h', null] as const)
      helpers.push({ id: `helper-${i}`, ...(type === undefined ? {} : { type }), status, ttl })
    }
    return { agentTypes, helpers }
  }
  const rows = (c: Case, at: number): AgentView[] =>
    c.helpers.map(h => helper(h.id, at, { status: h.status, ttl: h.ttl, ...(h.type === undefined ? {} : { type: h.type }) }))

  test(`a helper is eligible exactly when its type is listed or it has none; one held logs one agent-type stop line per generation (seed ${SEED}, ${COUNT} cases)`, () => {
    const seen = new Set<string>()
    forCases(SEED, COUNT, make, c => {
      for (const h of c.helpers) {
        for (const kind of kindsOf(c.agentTypes, h.type)) seen.add(kind)
        if (isSilent(h.status, h.ttl) && isHeldByType(c.agentTypes, h.type)) seen.add('held, and silent by rules 1 to 3')
      }
      const cfg = withTypes(c.agentTypes, { maxInFlight: 10 })
      const held = c.helpers.filter(h => !isSilent(h.status, h.ttl) && isHeldByType(c.agentTypes, h.type))
      const eligible = c.helpers.filter(h => !isSilent(h.status, h.ttl) && !isHeldByType(c.agentTypes, h.type))

      // the first tick of the generation, before the ping time: the line of each helper held, at once
      const t1 = tickAt(fresh(undefined, cfg), T0 + 1_000, rows(c, T0), cfg)
      expect(t1.launches).toEqual([])
      for (const h of c.helpers) {
        const expected = held.includes(h) ? [typeLine(h.id, T0 + 1_000, T0, h.type!)] : []
        expect(ofHelper(t1.logs, h.id), `the first tick's lines of ${h.id}`).toEqual(expected)
      }

      // the ping time: each eligible helper gets its ping; a held one gets no ping and no second line
      const t2 = tickAt(t1.state, T0 + DUE, rows(c, T0), cfg)
      expect(t2.launches.map(l => l.helperId)).toEqual(eligible.map(h => h.id))
      expect(lines(t2.logs, 'stop', 'agent-type')).toEqual([])
      for (const h of held) expect(ofHelper(t2.logs, h.id)).toEqual([])

      // later in the same generation: still none
      const t3 = tickAt(t2.state, T0 + DUE + 5_000, rows(c, T0), cfg)
      expect(t3.launches).toEqual([])
      expect(lines(t3.logs, 'stop', 'agent-type')).toEqual([])

      // a new generation logs it again, once
      const T1 = T0 + 390_000
      const t4 = tickAt(t3.state, T0 + 400_000, rows(c, T1), cfg)
      expect(t4.launches.filter(l => held.some(h => h.id === l.helperId))).toEqual([])
      expect(lines(t4.logs, 'stop', 'agent-type')).toEqual(held.map(h => typeLine(h.id, T0 + 400_000, T1, h.type!)))
      const t5 = tickAt(t4.state, T0 + 405_000, rows(c, T1), cfg)
      expect(lines(t5.logs, 'stop', 'agent-type')).toEqual([])

      for (const logs of [t1.logs, t2.logs, t3.logs, t4.logs, t5.logs]) expectAgentTypeOnlyOnItsLine(logs)
    })
    // the cases cover each kind of value
    expect([...ALL_KINDS, 'held, and silent by rules 1 to 3'].filter(kind => !seen.has(kind))).toEqual([])
  })
})

describe('Eligibility: the order of the rules (generated)', () => {
  const SEED = 0x6a7e_0045
  const COUNT = 400
  type Case = {
    agentTypes: string[]
    helpers: { id: string; type?: string; atDepthLimit: boolean; permanent?: 'server-tools' | 'unforkable' }[]
  }
  const make = (r: Random): Case => {
    const agentTypes = listOf(r)
    const n = 1 + r.int(6)
    const helpers: Case['helpers'] = []
    for (let i = 0; i < n; i++) {
      const type = typeOf(r, agentTypes)
      const permanent = r.chance(0.4) ? r.pick(['server-tools', 'unforkable'] as const) : undefined
      helpers.push({ id: `helper-${i}`, ...(type === undefined ? {} : { type }), atDepthLimit: r.chance(0.4), ...(permanent === undefined ? {} : { permanent }) })
    }
    return { agentTypes, helpers }
  }
  // with a nesting limit of 2, a helper under a parent that is not in the list has depth 2: rule 4 holds it
  const DEPTH_LIMIT = 2
  const rows = (c: Case): AgentView[] =>
    c.helpers.map(h =>
      helper(h.id, T0, { ...(h.type === undefined ? {} : { type: h.type }), ...(h.atDepthLimit ? { parentId: 'outside-the-list' } : {}) }),
    )
  /** the reason of the first rule that fails, of rules 4 to 6, from the design's order */
  const firstReason = (c: Case, h: Case['helpers'][number]): string | undefined =>
    h.atDepthLimit ? 'depth' : h.permanent !== undefined ? h.permanent : isHeldByType(c.agentTypes, h.type) ? 'agent-type' : undefined

  test(`a helper that fails rule 4 or 5 and rule 6 logs only the first one's line (seed ${SEED}, ${COUNT} cases)`, () => {
    const seen = new Set<string>()
    forCases(SEED, COUNT, make, c => {
      for (const h of c.helpers) {
        const failed = [h.atDepthLimit ? 4 : 0, h.permanent !== undefined ? 5 : 0, isHeldByType(c.agentTypes, h.type) ? 6 : 0].filter(n => n > 0)
        seen.add(`fails ${failed.join(' and ') || 'none'}`)
      }
      // the helpers' states, made by a tick that holds none of them
      const open = withTypes(allOf(c.helpers.map(h => h.type)))
      const t0 = tickAt(fresh(undefined, open), T0 + 1_000, rows(c), open, 10)
      expect(t0.logs).toEqual([])
      const state: CoreState = JSON.parse(JSON.stringify(t0.state)) as CoreState
      for (const h of c.helpers) if (h.permanent !== undefined) state.helpers[h.id]!.permanent = h.permanent

      const cfg = withTypes(c.agentTypes)
      const t1 = tickAt(state, T0 + 6_000, rows(c), cfg, DEPTH_LIMIT)
      for (const h of c.helpers) {
        const reason = firstReason(c, h)
        const mine = ofHelper(t1.logs, h.id)
        expect(mine.map(line => [line.event, line.reason]), `the lines of ${h.id}`).toEqual(reason === undefined ? [] : [['stop', reason]])
        if (reason === 'agent-type') expect(one(mine).agentType).toBe(h.type)
      }
      expectAgentTypeOnlyOnItsLine(t1.logs)
      // once per generation
      const t2 = tickAt(t1.state, T0 + 11_000, rows(c), cfg, DEPTH_LIMIT)
      expect(t2.logs).toEqual([])
    })
    // the cases cover each mix of the three rules
    const mixes = ['fails none', 'fails 4', 'fails 5', 'fails 6', 'fails 4 and 5', 'fails 4 and 6', 'fails 5 and 6', 'fails 4 and 5 and 6']
    expect(mixes.filter(mix => !seen.has(mix))).toEqual([])
  })
})

describe('The status line: warmCount and rule 6 (generated)', () => {
  const SEED = 0x6a7e_0077
  const COUNT = 300
  type Case = { agentTypes: string[]; helpers: { id: string; type?: string }[] }
  const make = (r: Random): Case => {
    const agentTypes = listOf(r)
    const n = 1 + r.int(6)
    const helpers: Case['helpers'] = []
    for (let i = 0; i < n; i++) {
      const type = typeOf(r, agentTypes)
      helpers.push({ id: `helper-${i}`, ...(type === undefined ? {} : { type }) })
    }
    return { agentTypes, helpers }
  }

  test(`warmCount leaves out a row whose type is not listed, and counts one whose type is listed or absent (seed ${SEED}, ${COUNT} cases)`, () => {
    const seen = new Set<string>()
    forCases(SEED, COUNT, make, c => {
      for (const h of c.helpers) for (const kind of kindsOf(c.agentTypes, h.type)) seen.add(kind)
      const agents = c.helpers.map(h => helper(h.id, T0, h.type === undefined ? {} : { type: h.type }))
      // every helper warm: a reused ping of each, under a config that holds none of them
      const open = withTypes(allOf(c.helpers.map(h => h.type)), { maxInFlight: 10 })
      const t = tickAt(fresh(undefined, open), T0 + DUE, agents, open)
      expect(t.launches).toHaveLength(c.helpers.length)
      let s = t.state
      t.launches.forEach((l, i) => {
        s = launched(s, { key: l.key, pingId: `ping-${i}`, at: T0 + DUE, config: open }).state
      })
      t.launches.forEach((_, i) => {
        s = measure(s, `ping-${i}`, T0 + DUE + 1_000, REUSED, open).state
      })
      const now = T0 + DUE + 4_000
      expect(warmCount(s, { now, agents, config: open })).toBe(c.helpers.length)
      const expected = c.helpers.filter(h => !isHeldByType(c.agentTypes, h.type)).length
      expect(warmCount(s, { now, agents, config: withTypes(c.agentTypes) })).toBe(expected)
    })
    expect(ALL_KINDS.filter(kind => !seen.has(kind))).toEqual([])
  })
})

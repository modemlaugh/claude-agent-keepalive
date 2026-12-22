// docs/design.md, "What is in force": which level decides each of the two
// lifetimes, and whether a change of the user's settings file would have an
// effect.
import { describe, expect, test } from 'claude-code/testing'
import { inForce, offerOf } from '../hooks/core/optimize'
import type { CacheValues, CacheVariable, Level, Source } from '../hooks/core/optimize'

const SOURCES: Source[] = ['policy', 'flag', 'local', 'project', 'user']

/** every variable not set and every source empty, but those given */
const values = (env: Partial<CacheValues['env']> = {}, settings: Partial<CacheValues['settings']> = {}): CacheValues => ({
  env: {
    FORCE_PROMPT_CACHING_5M: undefined,
    CLAUDE_CODE_PROMPT_CACHE_TTL: undefined,
    CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: undefined,
    ENABLE_PROMPT_CACHING_1H: undefined,
    DISABLE_PROMPT_CACHING: undefined,
    ...env,
  },
  settings: { policy: {}, flag: {}, local: {}, project: {}, user: {}, ...settings },
})

const LIFETIMES = [
  { of: 'main', other: 'others', variable: 'CLAUDE_CODE_PROMPT_CACHE_TTL', key: 'promptCacheTtl' },
  { of: 'others', other: 'main', variable: 'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL', key: 'subagentPromptCacheTtl' },
] as const

for (const { of, other, variable, key } of LIFETIMES) {
  const at = (sources: Source[], value: unknown): Partial<CacheValues['settings']> =>
    Object.fromEntries(sources.map((source) => [source, { [key]: value }]))
  const decides = (env: Partial<CacheValues['env']>, settings: Partial<CacheValues['settings']> = {}) =>
    inForce(values(env, settings))[of]

  describe(`What is in force for the ${of} lifetime`, () => {
    test('FORCE_PROMPT_CACHING_5M decides over everything', () => {
      const all = decides(
        { FORCE_PROMPT_CACHING_5M: '1', [variable]: '1h', ENABLE_PROMPT_CACHING_1H: '1' },
        at(SOURCES, '1h'),
      )
      expect(all).toEqual({ level: 'FORCE_PROMPT_CACHING_5M', ttl: '5m' })
    })

    test('then the variable of that lifetime', () => {
      const all = decides({ [variable]: '1h', ENABLE_PROMPT_CACHING_1H: '1' }, at(SOURCES, '5m'))
      expect(all).toEqual({ level: variable, ttl: '1h' })
    })

    for (const [i, source] of SOURCES.entries())
      test(`then the ${source} settings, before the sources below them`, () => {
        const lowest = source === 'user'
        const [value, beneath] = lowest ? (['5m', []] as const) : (['1h', SOURCES.slice(i + 1)] as const)
        const found = decides(
          { ENABLE_PROMPT_CACHING_1H: lowest ? '1' : undefined },
          { ...at([...beneath], '5m'), ...at([source], value) },
        )
        expect(found).toEqual({ level: source, ttl: value })
      })

    test('then ENABLE_PROMPT_CACHING_1H', () => {
      expect(decides({ ENABLE_PROMPT_CACHING_1H: '1' })).toEqual({ level: 'ENABLE_PROMPT_CACHING_1H', ttl: '1h' })
    })

    test('then the default, with no value', () => {
      expect(decides({})).toStrictEqual({ level: 'default' })
    })

    const wrongVariables = ['1H', '60m', '', ' 5m']
    const wrongSettings = [true, 3600, null, '1 h']

    test('a wrong value counts as not set at its own level, so the next one decides', () => {
      for (const env of wrongVariables)
        for (const policy of wrongSettings)
          expect(decides({ [variable]: env }, { ...at(['policy'], policy), ...at(['user'], '1h') }), `${env} ${policy}`).toEqual({
            level: 'user',
            ttl: '1h',
          })
      for (const source of SOURCES)
        for (const wrong of [...wrongVariables, ...wrongSettings])
          expect(decides({ ENABLE_PROMPT_CACHING_1H: '1' }, at([source], wrong)), `${source} ${wrong}`).toEqual({
            level: 'ENABLE_PROMPT_CACHING_1H',
            ttl: '1h',
          })
    })

    test('the two lifetimes do not mix', () => {
      const found = inForce(values({ [variable]: '1h' }, at(['user'], '5m')))
      expect(found[of]).toEqual({ level: variable, ttl: '1h' })
      expect(found[other]).toEqual({ level: 'default' })
      const settings = inForce(values({}, at(['user'], '5m')))
      expect([settings[of], settings[other]]).toEqual([{ level: 'user', ttl: '5m' }, { level: 'default' }])
    })
  })
}

describe('The switches', () => {
  const on = ['1', 'true', 'TRUE', 'Yes', 'oN']
  const off = ['0', 'false', 'no', 'off', '', '2', ' 1', 'yes please']

  test('are on with 1, true, yes or on, in any case', () => {
    for (const [name, level] of [
      ['FORCE_PROMPT_CACHING_5M', 'FORCE_PROMPT_CACHING_5M'],
      ['ENABLE_PROMPT_CACHING_1H', 'ENABLE_PROMPT_CACHING_1H'],
    ] as const) {
      for (const value of on) expect(inForce(values({ [name]: value })).main.level, `${name}=${value}`).toBe(level)
      for (const value of off) expect(inForce(values({ [name]: value })).others.level, `${name}=${value}`).toBe('default')
    }
    for (const value of on) expect(inForce(values({ DISABLE_PROMPT_CACHING: value })).isOff, value).toBe(true)
    for (const value of off) expect(inForce(values({ DISABLE_PROMPT_CACHING: value })).isOff, value).toBe(false)
  })

  test('DISABLE_PROMPT_CACHING turns caching off and decides no lifetime', () => {
    expect(inForce(values({ DISABLE_PROMPT_CACHING: '1' }))).toEqual({
      isOff: true,
      main: { level: 'default' },
      others: { level: 'default' },
      unread: [],
    })
  })
})

describe('A read that failed', () => {
  test('counts as not set, and is named', () => {
    const found = inForce(values({ FORCE_PROMPT_CACHING_5M: null }, { policy: null, user: { promptCacheTtl: '1h' } }))
    expect(found.main).toEqual({ level: 'user', ttl: '1h' })
    expect(found.unread).toEqual(['FORCE_PROMPT_CACHING_5M', 'policy'])
  })

  test('is named in the order of the levels, the switch that turns caching off last', () => {
    const all: CacheVariable[] = [
      'DISABLE_PROMPT_CACHING',
      'ENABLE_PROMPT_CACHING_1H',
      'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL',
      'CLAUDE_CODE_PROMPT_CACHE_TTL',
      'FORCE_PROMPT_CACHING_5M',
    ]
    const found = inForce(
      values(Object.fromEntries(all.map((name) => [name, null])), Object.fromEntries(SOURCES.map((source) => [source, null]))),
    )
    expect(found).toEqual({
      isOff: false,
      main: { level: 'default' },
      others: { level: 'default' },
      unread: [...all.slice().reverse().slice(0, 3), ...SOURCES, 'ENABLE_PROMPT_CACHING_1H', 'DISABLE_PROMPT_CACHING'],
    })
  })
})

describe('Whether a change is offered', () => {
  const above: Level[] = [
    'FORCE_PROMPT_CACHING_5M',
    'CLAUDE_CODE_PROMPT_CACHE_TTL',
    'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL',
    'policy',
    'flag',
    'local',
    'project',
  ]

  test('not when the advised value is in force already', () => {
    for (const level of [...above, 'user', 'ENABLE_PROMPT_CACHING_1H'] as Level[]) {
      expect(offerOf('1h', { level, ttl: '1h' }), level).toBe('in-force')
      expect(offerOf('5m', { level, ttl: '5m' }), level).toBe('in-force')
    }
  })

  test('not when something above the user\'s file decides', () => {
    for (const level of above) {
      expect(offerOf('1h', { level, ttl: '5m' }), level).toBe('above')
      expect(offerOf('5m', { level, ttl: '1h' }), level).toBe('above')
    }
  })

  test('yes when the user\'s file, ENABLE_PROMPT_CACHING_1H or the default decides', () => {
    expect(offerOf('1h', { level: 'user', ttl: '5m' })).toBe('offer')
    expect(offerOf('5m', { level: 'ENABLE_PROMPT_CACHING_1H', ttl: '1h' })).toBe('offer')
    expect(offerOf('1h', { level: 'default' })).toBe('offer')
    expect(offerOf('5m', { level: 'default' })).toBe('offer')
  })
})

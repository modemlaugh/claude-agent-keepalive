// docs/design.md, "The advice": the four groups, the line of 5%, the headless
// runs with their folders, and the note about headless runs. every run here has
// read price 0.05; costs are in fortieths.
import { describe, expect, test } from 'claude-code/testing'
import { adviceOf, placesOf } from '../hooks/core/optimize'
import type { Advice, Analysis, Group, Run } from '../hooks/core/optimize'
import { H, K, U, Y, places, req, run, wait } from './optimize-fixtures'

const HEADLESS = { kind: 'headless' } as const
const HELPER = { kind: 'helper' } as const

const groupOf = (analysis: Analysis, name: Group['name'] = 'main') => analysis.groups.find((g) => g.name === name)!
const advise = (runs: Run[], name?: Group['name']) => groupOf(adviceOf(runs, places), name)
const headlessAdvice = (runs: Run[], name: Group['name'] = 'headless-5m'): Advice => advise(runs, name).advice
const folders = (advice: Advice) => advice.exceptions.map((e) => e.folder)

/** `count` runs, made from their number, which starts at 1 */
const several = (count: number, make: (j: number) => Run) => Array.from({ length: count }, (_, i) => make(i + 1))

/** a helper on one hour with a kept wait: 8,200,000 at one hour, 5,600,000 with pings */
const onHour = (more = 0) =>
  run({
    kind: 'helper',
    ttl: '1h',
    requests: [
      req({ ttl: '1h', write: 100_000 }),
      req({ ttl: '1h', read: 100_000, wait: wait({ before: '1h' }) }),
      req({ ttl: '1h', read: more }),
    ],
  })

/** a helper on five minutes with two waits of 12 pings: 10,200,000 with pings, 8,400,000 at one hour */
const manyPings = (more = 0) =>
  run({
    kind: 'helper',
    requests: [
      req({ write: 100_000 }),
      req({ read: 100_000, wait: wait({ ms: 3_300_000 }) }),
      req({ read: 100_000, wait: wait({ ms: 3_300_000 }) }),
      req({ read: more }),
    ],
  })

describe('Main conversations', () => {
  test('go to one hour when that is cheaper', () => {
    const main = advise([Y('/p/a')])
    expect(main.advice).toEqual({ verdict: 'change', to: '1h', cost: 8_200_000, saving: 1_800_000, exceptions: [] })
    expect(main.now).toBe(10_000_000)
    expect(main.at).toEqual({ '5m': 10_000_000, '1h': 8_200_000 })
  })

  test('go to five minutes when that is cheaper', () => {
    expect(advise([H('/p/a')]).advice).toEqual({ verdict: 'change', to: '5m', cost: 5_000_000, saving: 3_000_000, exceptions: [] })
  })

  test('keep the lifetime in use when it is the cheaper one', () => {
    expect(advise([U('/p/a')]).advice).toEqual({ verdict: 'cheapest', to: '5m', cost: 5_000_000, saving: 0, exceptions: [] })
  })

  test('change from a saving of exactly 5% on, not just under it', () => {
    expect(advise([Y('/p/a', 1, 13_000_000)]).advice.verdict).toBe('change')
    const under = advise([Y('/p/a', 1, 13_000_001)]).advice
    expect([under.verdict, under.saving]).toEqual(['small', 1_800_000])
  })

  test('are one group with a cost now of each run at its own lifetime', () => {
    const main = advise([H('/p/a'), Y('/p/a')])
    expect(main.runs).toEqual({ '5m': 1, '1h': 1 })
    expect(main.now).toBe(18_000_000)
    expect(main.at).toEqual({ '5m': 15_000_000, '1h': 16_200_000 })
    expect([main.advice.verdict, main.advice.to, main.advice.saving]).toEqual(['change', '5m', 3_000_000])
  })

  test('keep what they have when that costs less than either single lifetime', () => {
    const main = advise([U('/p/a'), K('/p/a')])
    expect(main.now).toBe(13_200_000)
    expect(main.advice).toEqual({ verdict: 'cheapest', to: '5m', cost: 15_000_000, saving: -1_800_000, exceptions: [] })
  })

  test('change nothing when the two choices cost the same', () => {
    const tied = run({
      requests: [req({ write: 160_000 }), req({ write: 100_000, wait: wait({ cached: 160_000, isLost: true, lost: 100_000 }) })],
    })
    const main = advise([tied])
    expect(main.at).toEqual({ '5m': 13_000_000, '1h': 13_000_000 })
    expect([main.advice.verdict, main.advice.saving]).toEqual(['tie', 0])
  })

  test('change nothing when the cost now is 0', () => {
    expect(advise([run({ requests: [req()] })]).advice).toEqual({ verdict: 'tie', to: '5m', cost: 0, saving: 0, exceptions: [] })
  })
})

describe('Helpers', () => {
  test('on one hour go to five minutes with pings', () => {
    const helpers = advise([onHour()], 'helpers')
    expect(helpers.now).toBe(8_200_000)
    expect(helpers.at).toStrictEqual({ '1h': 8_200_000, pings: 5_600_000 })
    expect(helpers.advice).toEqual({ verdict: 'change', to: '5m', cost: 5_600_000, saving: 2_600_000, exceptions: [] })
  })

  test('go to one hour when the pings cost more', () => {
    const helpers = advise([manyPings()], 'helpers')
    expect(helpers.now).toBe(10_200_000)
    expect(helpers.advice).toEqual({ verdict: 'change', to: '1h', cost: 8_400_000, saving: 1_800_000, exceptions: [] })
  })

  test('change from a saving of 5% on, in both directions', () => {
    const verdict = (helper: Run) => advise([helper], 'helpers').advice.verdict
    expect([verdict(onHour(21_900_000)), verdict(onHour(21_900_001))]).toEqual(['change', 'small'])
    expect([verdict(manyPings(12_900_000)), verdict(manyPings(12_900_001))]).toEqual(['change', 'small'])
  })

  test('change nothing when the two choices cost the same', () => {
    // 15 pings cost 15 * 2 * 100,000 = 3,000,000, what a one-hour write costs more than a five-minute one
    const tied = run({
      kind: 'helper',
      ttl: '1h',
      requests: [
        req({ ttl: '1h', write: 100_000 }),
        req({ ttl: '1h', read: 100_000, wait: wait({ ms: 4_050_000, before: '1h' }) }),
      ],
    })
    expect(advise([tied], 'helpers').advice).toEqual({ verdict: 'tie', to: '5m', cost: 8_200_000, saving: 0, exceptions: [] })
  })
})

describe('Headless runs', () => {
  test('keep the 5% line', () => {
    const at = headlessAdvice([Y('/p/a', 1, 13_000_000, HEADLESS)])
    expect([at.verdict, at.to, at.cost]).toEqual(['change', '1h', 34_200_000])
    const under = headlessAdvice([Y('/p/a', 1, 13_000_001, HEADLESS)])
    expect([under.verdict, under.cost]).toEqual(['small', 34_200_002])
  })

  test('are two groups by their lifetime', () => {
    const analysis = adviceOf([H('/p/a', 1, HEADLESS), U('/p/a', 1, HEADLESS)], places)
    expect(analysis.groups.map((g) => g.name)).toEqual(['headless-5m', 'headless-1h'])
    expect(analysis.groups[0]!.advice.verdict).toBe('cheapest')
    expect(analysis.groups[1]!.advice).toEqual({ verdict: 'change', to: '5m', cost: 5_000_000, saving: 3_000_000, exceptions: [] })
  })

  test('take no exception when every folder is better on the other lifetime', () => {
    const advice = headlessAdvice([Y('/p/a', 1, 0, HEADLESS), Y('/p/b', 1, 0, HEADLESS)])
    expect(advice).toEqual({ verdict: 'change', to: '1h', cost: 16_400_000, saving: 3_600_000, exceptions: [] })
  })

  const oneException = () => [U('/p/a', 1, HEADLESS), U('/p/a', 1, HEADLESS), Y('/p/b', 1, 0, HEADLESS)]
  const oneExceptionAdvice: Advice = {
    verdict: 'change',
    to: '5m',
    cost: 18_200_000,
    saving: 1_800_000,
    exceptions: [{ folder: '"/p/b"', saving: 1_800_000 }],
  }

  test('keep the lifetime in use when two results have one exception each', () => {
    expect(headlessAdvice(oneException())).toEqual(oneExceptionAdvice)
  })

  test('take the result with fewer exceptions when two cost the same', () => {
    const runs = [U('/p/u', 1, HEADLESS), ...several(4, (j) => Y(`/p/${j}`, 1, 0, HEADLESS))]
    const group = advise(runs, 'headless-5m')
    expect(group.now).toBe(45_000_000)
    expect(group.advice).toEqual({
      verdict: 'change',
      to: '1h',
      cost: 37_800_000,
      saving: 7_200_000,
      exceptions: [{ folder: '"/p/u"', saving: 3_000_000 }],
    })
  })

  test('on one hour, a tie in the number of exceptions goes to the lifetime in use', () => {
    const group = advise([H('/p/a', 1, HEADLESS), K('/p/b', HEADLESS)], 'headless-1h')
    expect(group.now).toBe(16_200_000)
    expect(group.advice).toEqual({
      verdict: 'change',
      to: '1h',
      cost: 13_200_000,
      saving: 3_000_000,
      exceptions: [{ folder: '"/p/a"', saving: 3_000_000 }],
    })
  })

  const twelve = () => [
    ...several(6, (j) => U(`/p/u${j}`, j, HEADLESS)),
    ...several(6, (j) => Y(`/p/y${j}`, j, 0, HEADLESS)),
  ]

  test('take at most five exceptions, those that save most, the largest first', () => {
    const group = advise(twelve(), 'headless-5m')
    expect(group.now).toBe(315_000_000)
    expect([group.advice.to, group.advice.cost]).toEqual(['5m', 279_000_000])
    expect(group.advice.exceptions).toEqual([
      { folder: '"/p/y6"', saving: 10_800_000 },
      { folder: '"/p/y5"', saving: 9_000_000 },
      { folder: '"/p/y4"', saving: 7_200_000 },
      { folder: '"/p/y3"', saving: 5_400_000 },
      { folder: '"/p/y2"', saving: 3_600_000 },
    ])
  })

  test('give the same advice whatever the order of the runs', () => {
    const forward = adviceOf(twelve(), places)
    expect(forward.groups.length).toBe(1)
    expect(adviceOf(twelve().reverse(), places)).toEqual(forward)
  })

  test('make a folder an exception from 5% of its own cost on', () => {
    const runs = (r: number) => [
      ...several(6, (j) => U(`/p/u${j}`, 1, HEADLESS)),
      Y('/p/b', 5, 0, HEADLESS),
      Y('/p/a', 1, r, HEADLESS),
    ]
    const at = headlessAdvice(runs(13_000_000))
    expect([at.to, at.cost, folders(at)]).toEqual(['5m', 105_200_000, ['"/p/b"', '"/p/a"']])
    expect(at.exceptions.map((e) => e.saving)).toEqual([9_000_000, 1_800_000])
    const under = headlessAdvice(runs(13_000_001))
    expect([under.to, under.cost, folders(under)]).toEqual(['5m', 107_000_002, ['"/p/b"']])
  })

  test('measure the 5% of an exception at the base, not at the lifetime in use', () => {
    const u = run({ kind: 'headless', folder: '/p/u', requests: [req({ write: 100_000 }), req({ read: 27_000_000 })] })
    const group = advise([u, ...several(8, (j) => Y(`/p/y${j}`, 1, 0, HEADLESS))], 'headless-5m')
    expect(group.now).toBe(139_000_000)
    expect(group.advice).toEqual({ verdict: 'change', to: '1h', cost: 127_600_000, saving: 11_400_000, exceptions: [] })
  })

  test('make no exception of a folder that saves nothing', () => {
    const nothing = run({ kind: 'headless', folder: '/p/z', requests: [req()] })
    expect(headlessAdvice([...oneException(), nothing])).toEqual(oneExceptionAdvice)
  })

  test('order folders that save the same by their paths', () => {
    const advice = headlessAdvice([
      U('/p/u1', 1, HEADLESS),
      U('/p/u2', 1, HEADLESS),
      Y('/p/b', 1, 0, HEADLESS),
      Y('/p/a', 1, 0, HEADLESS),
    ])
    expect(folders(advice)).toEqual(['"/p/a"', '"/p/b"'])
  })

  test('order the temporary folders last among those that save the same', () => {
    const advice = headlessAdvice([
      U('/p/u1', 1, HEADLESS),
      U('/p/u2', 1, HEADLESS),
      Y('/tmp/x', 1, 0, HEADLESS),
      Y('/z', 1, 0, HEADLESS),
    ])
    expect(folders(advice)).toEqual(['"/z"', 'temporary folders'])
  })

  test('add up the runs of one folder, whose path is as the logs give it', () => {
    const runs = [
      ...several(3, (j) => U(`/p/u${j}`, 1, HEADLESS)),
      Y('/p/b', 1, 0, HEADLESS),
      Y('/p/b', 1, 0, HEADLESS),
      Y('/p/b/', 1, 0, HEADLESS),
    ]
    expect(headlessAdvice(runs).exceptions).toEqual([
      { folder: '"/p/b"', saving: 3_600_000 },
      { folder: '"/p/b/"', saving: 1_800_000 },
    ])
  })

  test('name no folder for a change under 5% of the group', () => {
    const group = advise([U('/p/u', 100, HEADLESS), Y('/p/b', 1, 0, HEADLESS)], 'headless-5m')
    expect(group.now).toBe(510_000_000)
    expect(group.advice).toEqual({ verdict: 'small', to: '5m', cost: 508_200_000, saving: 1_800_000, exceptions: [] })
  })

  test('take all temporary folders as one', () => {
    const named = placesOf({
      CLAUDE_CONFIG_DIR: undefined,
      HOME: '/home/u',
      USERPROFILE: undefined,
      TMPDIR: undefined,
      TEMP: undefined,
      TMP: '/scratch/t',
    })
    const temporary = ['/tmp', '/private/tmp/x', '/var/folders/z/T', '/private/var/folders/z/T', '/scratch/t/q']
    const runs = [
      U('/p/u1', 1, HEADLESS),
      U('/p/u2', 1, HEADLESS),
      ...[...temporary, '/tmpfoo'].map((folder) => Y(folder, 1, 0, HEADLESS)),
    ]
    expect(groupOf(adviceOf(runs, named), 'headless-5m').advice.exceptions).toEqual([
      { folder: 'temporary folders', saving: 9_000_000 },
      { folder: '"/tmpfoo"', saving: 1_800_000 },
    ])
  })

  test('count runs with no folder in the totals, and make them no exception', () => {
    const runs = [
      ...several(6, (j) => U(`/p/u${j}`, 2, HEADLESS)),
      Y(undefined, 1, 0, HEADLESS),
      Y(undefined, 1, 0, HEADLESS),
      Y('/p/b', 5, 0, HEADLESS),
    ]
    const group = advise(runs, 'headless-5m')
    expect(group.now).toBe(130_000_000)
    expect(group.advice).toEqual({
      verdict: 'change',
      to: '5m',
      cost: 121_000_000,
      saving: 9_000_000,
      exceptions: [{ folder: '"/p/b"', saving: 9_000_000 }],
    })
  })
})

describe('The note about headless runs', () => {
  const headless = () => [U('/p/a', 1, HEADLESS), H('/p/a', 1, HEADLESS)]

  test('says what a change for main conversations does to them', () => {
    expect(adviceOf([Y('/p/a'), ...headless()], places).headless).toEqual({ now: 13_000_000, then: 16_000_000 })
    expect(adviceOf([H('/p/a'), ...headless()], places).headless).toEqual({ now: 13_000_000, then: 10_000_000 })
  })

  test('is not there without a change, or without headless runs', () => {
    const without = adviceOf([U('/p/a'), U('/p/a', 1, HEADLESS)], places)
    expect(without.groups.length).toBe(2)
    expect(without.headless).toBe(undefined)
    const alone = adviceOf([Y('/p/a'), onHour()], places)
    expect(alone.groups.map((g) => [g.name, g.advice.verdict])).toEqual([
      ['main', 'change'],
      ['helpers', 'change'],
    ])
    expect(alone.headless).toBe(undefined)
  })
})

describe('The groups', () => {
  test('count the runs, requests, waits and lost tokens of their runs', () => {
    const main = advise([Y('/p/a'), Y('/p/a')])
    expect([main.runs, main.requests, main.waits, main.lostWaits, main.lostTokens]).toEqual([
      { '5m': 2, '1h': 0 },
      6,
      2,
      2,
      200_000,
    ])
    const kept = advise([K('/p/a')])
    expect([kept.requests, kept.waits, kept.lostWaits, kept.lostTokens]).toEqual([2, 1, 0, 0])
  })

  test('come in the order of the table', () => {
    const runs = [U('/p/a', 1, HELPER), H('/p/a', 1, HEADLESS), U('/p/a', 1, HEADLESS), U('/p/a')]
    expect(adviceOf(runs, places).groups.map((g) => g.name)).toEqual(['main', 'headless-5m', 'headless-1h', 'helpers'])
  })

  test('are not there without a run', () => {
    expect(adviceOf([], places)).toEqual({ groups: [] })
    expect(adviceOf([U('/p/a')], places).groups.length).toBe(1)
  })
})

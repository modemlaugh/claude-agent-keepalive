// docs/design.md, "The rows" and "The names": the runs as the rows of the four
// tables. every run here has read price 0.05 unless its model says another;
// costs are in fortieths.
import { describe, expect, test } from 'claude-code/testing'
import { analysisOf, placesOf } from '../hooks/core/optimize'
import type { Analysis, List, PlaceEnv, Places, Row, Run } from '../hooks/core/optimize'
import { H, K, T, U, Y, Z, places, req, run, wait } from './optimize-fixtures'

const HEADLESS = { kind: 'headless' } as const
const HELPER = { kind: 'helper' } as const
const DAY = 86_400_000

const placesFor = (env: Partial<PlaceEnv>): Places =>
  placesOf({
    CLAUDE_CONFIG_DIR: undefined,
    HOME: undefined,
    USERPROFILE: undefined,
    TMPDIR: undefined,
    TEMP: undefined,
    TMP: undefined,
    ...env,
  })

const analysis = (runs: readonly Run[], at: Places = places): Analysis => analysisOf(runs, at)
const names = (list: List) => list.rows.map((row) => row.name)
const named = (list: List, name: string): Row => list.rows.find((row) => row.name === name)!

/** `count` runs, made from their number, which starts at 1 */
const several = (count: number, make: (s: number) => Run) => Array.from({ length: count }, (_, i) => make(i + 1))

describe('The rows of the kinds', () => {
  test('come in the order of the table, and only those with runs', () => {
    const of = (runs: Run[]) => [analysis(runs).kinds.map((row) => row.kind), analysis(runs).runs]
    const all = [U('/p/a', 1, HELPER), H('/p/a', 1, HEADLESS), U('/p/a', 1, HEADLESS), U('/p/a')]
    expect(of(all)).toEqual([['main', 'headless-5m', 'headless-1h', 'helpers'], 4])
    expect(of([U('/p/a')])).toEqual([['main'], 1])
    expect(of([])).toEqual([[], 0])
  })

  test('add up their runs', () => {
    expect(analysis([Y('/p/a'), Y('/p/b')]).kinds).toStrictEqual([
      {
        kind: 'main',
        runs: { '5m': 2, '1h': 0 },
        days: 1,
        requests: 6,
        waits: 2,
        lostWaits: 2,
        lostTokens: 200_000,
        now: 20_000_000,
        at: { '5m': 20_000_000, '1h': 16_400_000 },
      },
    ])
  })

  test('of the helpers have five minutes with and without pings', () => {
    const [helpers] = analysis([Y('/p/a', 1, 0, HELPER), Z('/p/a', HELPER)]).kinds
    expect(helpers!.now).toBe(15_600_000)
    expect(helpers!.at).toStrictEqual({ '5m': 20_000_000, '1h': 16_400_000, pings: 11_200_000 })
  })

  test('count the runs of each lifetime, each at its own cost', () => {
    const [main] = analysis([U('/p/a'), K('/p/a')]).kinds
    expect([main!.runs, main!.now, main!.at]).toStrictEqual([
      { '5m': 1, '1h': 1 },
      13_200_000,
      { '5m': 15_000_000, '1h': 16_200_000 },
    ])
  })
})

describe('The days of a row', () => {
  test('are the different UTC days of its requests', () => {
    const starting = (at: number) => run({ requests: [req({ start: at, write: 100_000 })] })
    const two = analysis([starting(T + DAY - 1), starting(T + DAY), starting(T + DAY * 1.5)])
    expect([two.kinds[0]!.days, two.folders.rows[0]!.days]).toEqual([2, 2])
    const one = analysis([run({ start: T, end: T + 2 * DAY, requests: [req({ start: T, write: 1 }), req({ start: T + 2 * DAY, write: 1 })] })])
    expect([one.kinds[0]!.days, one.folders.rows[0]!.days]).toEqual([2, 2])
  })

  test('are its own for each agent type', () => {
    const helper = (agentType: string, day: number) => U('/p/a', 1, { kind: 'helper', agentType, start: T + day * DAY })
    const found = analysis([helper('a', 0), helper('a', 0), helper('b', 0), helper('b', 1), helper('b', 2)])
    expect([named(found.types, '"a"').days, named(found.types, '"b"').days, found.kinds[0]!.days]).toEqual([1, 3, 3])
  })
})

describe('The rows of the models', () => {
  const OPUS = () => req({ write: 100_000 })
  const FABLE = () => req({ model: 'claude-fable-5-2', write: 100_000 })
  const numbers = ({ runs, requests, now, readPrice, isAssumed }: Row) => ({ runs, requests, now, readPrice, isAssumed })

  test('hold a run with two models each, with its own requests', () => {
    const found = analysis([run({ requests: [OPUS(), FABLE()] }), run({ requests: [OPUS()] })])
    expect(numbers(named(found.models, '"claude-opus-5-6"'))).toStrictEqual({
      runs: { '5m': 2, '1h': 0 },
      requests: 2,
      now: 10_000_000,
      readPrice: 0.05,
      isAssumed: false,
    })
    expect(numbers(named(found.models, '"claude-fable-5-2"'))).toStrictEqual({
      runs: { '5m': 1, '1h': 0 },
      requests: 1,
      now: 5_000_000,
      readPrice: 0.025,
      isAssumed: false,
    })
    const [main] = found.kinds
    expect([main!.runs, main!.requests, main!.now]).toEqual([{ '5m': 2, '1h': 0 }, 3, 15_000_000])
  })

  test('mark a model that the plugin does not know, with the price that it assumed', () => {
    const of = (model: string | undefined) => run({ requests: [req({ model, write: 100_000 })] })
    const { models } = analysis([of(undefined), of('claude-opus-4-1'), of('claude-example-9')])
    expect(models.rows.map((row) => [row.name, row.readPrice, row.isAssumed])).toEqual([
      ['"claude-example-9"', 0.1, true],
      ['"claude-opus-4-1"', 0.1, true],
      ['unknown', 0.1, true],
    ])
  })
})

describe('The rows of the agent types and of the folders', () => {
  test('have agent types of helpers alone, and one without a type is unknown', () => {
    const reviewer = () => U('/p/a', 1, { kind: 'helper', agentType: 'code-reviewer' })
    const { types } = analysis([reviewer(), reviewer(), U('/p/a', 1, HELPER), U('/p/a')])
    expect(types.rows.map((row) => [row.kind, row.name, row.runs])).toEqual([
      ['helpers', '"code-reviewer"', { '5m': 2, '1h': 0 }],
      ['helpers', 'unknown', { '5m': 1, '1h': 0 }],
    ])
  })

  test('have a row of a folder for each kind', () => {
    const { folders } = analysis([U('/p/a', 1, HELPER), U('/p/a')])
    expect(folders.rows.map((row) => [row.kind, row.name])).toEqual([
      ['main', '"/p/a"'],
      ['helpers', '"/p/a"'],
    ])
  })

  test('come by their cost, then by kind, then by name, with the unnamed last', () => {
    const { folders } = analysis([
      U(undefined),
      U('/p/b'),
      U('/p/a', 1, HELPER),
      U('/tmp/x'),
      U('/p/a'),
      Y('/p/c'),
    ])
    expect(folders.rows.map((row) => [row.kind, row.name])).toEqual([
      ['main', '"/p/c"'],
      ['main', '"/p/a"'],
      ['main', '"/p/b"'],
      ['main', 'temporary folders'],
      ['main', 'unknown'],
      ['helpers', '"/p/a"'],
    ])
  })
})

test('the unnamed come after a name that sorts after their own words', () => {
  const of = (model: string | undefined) => run({ folder: undefined, requests: [req({ model, write: 100_000 })] })
  expect(names(analysis([of(undefined), of('zeta')]).models)).toEqual(['"zeta"', 'unknown'])
  expect(names(analysis([U('/tmp/x'), U('z:/p')]).folders)).toEqual(['"z:/p"', 'temporary folders'])
})

/** three helper runs on three days. the first has two models, one with a kept wait and one with a lost one; the
 * second lost a wait; the third names no type, folder or model */
function threeHelpers(): Run[] {
  const written = (model: string | undefined) => req({ model, write: 100_000 })
  const kept = (model: string | undefined) => req({ model, read: 90_000, write: 10_000, wait: wait({ isLost: false }) })
  const lost = (model: string) => req({ model, read: 10_000, write: 90_000, wait: wait({ isLost: true, lost: 90_000 }) })
  const helper = (day: number, over: Partial<Run>) => run({ kind: 'helper', start: T + day * DAY, end: T + day * DAY, ...over, requests: over.requests?.map(request => ({ ...request, start: T + day * DAY })) ?? [] })
  const opus = 'claude-opus-5-6'
  const fable = 'claude-fable-5-2'
  return [
    helper(0, { agentType: 'a', requests: [written(opus), kept(opus), written(fable), lost(fable)] }),
    helper(1, { agentType: 'a', requests: [written(opus), lost(opus)] }),
    helper(2, { folder: undefined, requests: [written(undefined), kept(undefined)] }),
  ]
}

describe('Every figure of a list\'s row', () => {
  const runs = (count: number) => ({ '5m': count, '1h': 0 })
  /** runs, days, requests, waits, lost waits, lost tokens, the cost as it was, and each choice */
  const row = (
    name: string,
    [count, days, requests, waits, lostWaits, lostTokens, now]: number[],
    [short, hour, pings]: number[],
  ) => ({
    kind: 'helpers',
    name,
    runs: runs(count!),
    days,
    requests,
    waits,
    lostWaits,
    lostTokens,
    now,
    at: { '5m': short, '1h': hour, pings },
  })
  const priced = (price: number, isAssumed: boolean, of: ReturnType<typeof row>) => ({ ...of, readPrice: price, isAssumed })

  // as it was:     opus 5,000,000 + 1,080,000 (2 pings) + 5,000,000 + 4,520,000; fable 5,000,000 + 4,510,000;
  //                no model 5,000,000 + 1,660,000
  // five minutes:  a helper's kept wait is written again: 5,000,000 in place of 1,080,000, and of 1,660,000
  // one hour:      8,000,000 for a first write; kept 980,000 and 1,160,000; lost 200,000 and 100,000
  // with pings:    kept as it was; lost 600,000 and 300,000
  const UNKNOWN = [1, 1, 2, 1, 0, 0, 6_660_000]
  const UNKNOWN_AT = [10_000_000, 9_160_000, 6_660_000]
  const A = [2, 2, 6, 3, 2, 180_000, 25_110_000]
  const A_AT = [29_030_000, 25_280_000, 16_980_000]

  test('is that of its own requests, for each model', () => {
    expect(analysis(threeHelpers()).models.rows).toStrictEqual([
      priced(0.05, false, row('"claude-opus-5-6"', [2, 2, 4, 2, 1, 90_000, 15_600_000], [19_520_000, 17_180_000, 11_680_000])),
      priced(0.025, false, row('"claude-fable-5-2"', [1, 1, 2, 1, 1, 90_000, 9_510_000], [9_510_000, 8_100_000, 5_300_000])),
      priced(0.1, true, row('unknown', UNKNOWN, UNKNOWN_AT)),
    ])
  })

  test('is that of its own runs, for each agent type and folder', () => {
    const { types, folders } = analysis(threeHelpers())
    expect(types.rows).toStrictEqual([row('"a"', A, A_AT), row('unknown', UNKNOWN, UNKNOWN_AT)])
    expect(folders.rows).toStrictEqual([row('"/p/a"', A, A_AT), row('unknown', UNKNOWN, UNKNOWN_AT)])
  })

  test('adds up with the others of its list to the kind, but for runs and days of the models', () => {
    const { kinds, models, types, folders } = analysis([...threeHelpers(), Y('/p/a')])
    const figures = (rows: Row[]) =>
      rows.reduce(
        (sums, row) =>
          [row.requests, row.waits, row.lostWaits, row.lostTokens, row.now, row.at['5m'], row.at['1h'], row.at.pings ?? 0].map(
            (figure, i) => figure + sums[i]!,
          ),
        [0, 0, 0, 0, 0, 0, 0, 0],
      )
    expect(kinds.map((kind) => kind.kind)).toEqual(['main', 'helpers'])
    for (const kind of kinds)
      for (const list of kind.kind === 'helpers' ? [models, types, folders] : [models, folders])
        expect(figures(list.rows.filter((row) => row.kind === kind.kind))).toEqual(figures([kind]))
  })
})

describe('A long list', () => {
  const NONE_LEFT = { rows: 0, cost: 0 }

  test('shows at most the 20 rows that cost most, and adds up the rest', () => {
    const of = (count: number) => analysis(several(count, (s) => U(`/p/${s}`, s)))
    const { folders, kinds } = of(23)
    expect([folders.rows.length, folders.rows[0]!.name, folders.rows[19]!.name]).toEqual([20, '"/p/23"', '"/p/4"'])
    expect(folders.rest).toEqual({ rows: 3, cost: 30_000_000 })
    expect(kinds[0]!.runs).toEqual({ '5m': 23, '1h': 0 })
    expect(of(21).folders.rest).toEqual({ rows: 1, cost: 5_000_000 })
    expect([of(20).folders.rows.length, of(20).folders.rest]).toEqual([20, NONE_LEFT])
  })

  test('has the same limit for the models and the agent types', () => {
    const models = analysis(several(21, (s) => run({ requests: [req({ model: `m-${s}`, write: 100_000 * s })] }))).models
    const types = analysis(several(21, (s) => U('/p/a', s, { kind: 'helper', agentType: `t-${s}` }))).types
    for (const list of [models, types]) expect([list.rows.length, list.rest.rows, list.rest.cost]).toEqual([20, 1, 5_000_000])
    expect(models.rest.assumed).toEqual(['"m-1"'])
  })
})

describe('The names of the rows', () => {
  test('take two folders as one only when their paths are equal as the logs give them', () => {
    const of = (folder: string) => Y(folder, 1, 0, HEADLESS)
    const { folders } = analysis([of('/p/b'), of('/p/b'), of('/p/b/')])
    expect(folders.rows.map((row) => [row.name, row.runs, row.now, row.at['1h']])).toEqual([
      ['"/p/b"', { '5m': 2, '1h': 0 }, 20_000_000, 16_400_000],
      ['"/p/b/"', { '5m': 1, '1h': 0 }, 10_000_000, 8_200_000],
    ])
  })

  test('join all temporary folders, also in other letters on a drive', () => {
    const windows = placesFor({ USERPROFILE: 'C:\\Users\\jane', TEMP: 'C:\\Users\\jane\\Temp' })
    const runs = several(3, (s) => Y(`c:/USERS/JANE/TEMP/run-${s}`, 2, 0, HEADLESS))
    const { folders } = analysis(runs, windows)
    expect(folders.rows.map((row) => [row.name, row.runs])).toEqual([['temporary folders', { '5m': 3, '1h': 0 }]])
  })

  test('write two spellings of a folder on a drive as the smallest, in either order and over all kinds', () => {
    const none = placesFor({})
    const mixed = [Y('c:/p/Work', 2, 0, HEADLESS), U('C:/P/WORK')]
    for (const runs of [mixed, [...mixed].reverse()])
      expect(names(analysis(runs, none).folders)).toEqual(['"C:/P/WORK"', '"C:/P/WORK"'])
    expect(names(analysis([Y('/p/a'), Y('/p/A')], none).folders)).toEqual(['"/p/A"', '"/p/a"'])
  })

  test('take a folder on a drive as one, written with either slash and with one at its end', () => {
    const { folders } = analysis([U('C:\\P\\Work'), U('c:/p/work'), U('C:\\P\\Work\\')], placesFor({}))
    expect(folders.rows.map((row) => [row.name, row.runs['5m']])).toEqual([['"C:\\P\\Work"', 3]])
  })

  test('clean an agent type and a model, and keep the home folder\'s path', () => {
    const helper = (agentType: string) => U('/p/a', 1, { kind: 'helper', agentType })
    const { types } = analysis([helper('a\nb"c|d'), helper('x'.repeat(201)), helper('/home/u/x')])
    expect(names(types).sort()).toEqual(['"/home/u/x"', '"a?b\'c|d"', `"${'x'.repeat(99)}…${'x'.repeat(100)}"`])
    const { models } = analysis([run({ requests: [req({ model: '/home/u/x', write: 1 })] })])
    expect(names(models)).toEqual(['"/home/u/x"'])
  })
})

/** an object and all that it holds, frozen */
function frozen<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(frozen)
    Object.freeze(value)
  }
  return value
}

test('the order of the runs changes nothing, and the input stays', () => {
  const two = run({ requests: [req({ write: 100_000 }), req({ model: 'claude-fable-5-2', write: 100_000 })] })
  const runs = [
    Y('/p/a', 1, 0, HELPER),
    Z('/p/a', HELPER),
    two,
    run({ requests: [req({ write: 100_000 })] }),
    U(undefined),
    U('/p/b'),
    U('/tmp/x'),
    U('C:/p/w'),
    U('c:/P/W'),
    Y('/p/c'),
  ]
  const fixed = frozen({ ...places, temp: [...places.temp] })
  const forward = analysisOf(frozen(runs), fixed)
  expect(analysisOf(frozen([...runs].reverse()), fixed)).toEqual(forward)
})

test('each model counts only its own request days', () => {
  const found = analysis([run({ requests: [req({ start: T, write: 1 }), req({ start: T + 2 * DAY, model: 'other', write: 1 })] })])
  expect(found.kinds[0]!.days).toBe(2)
  expect(found.models.rows.map(row => row.days)).toEqual([1, 1])
})

test('every long list orders the full names and uses the cost as it was for its rest', () => {
  const runs = Array.from({ length: 25 }, (_, n) => run({
    kind: 'helper', ttl: '1h', folder: `/p/${String(n).padStart(2, '0')}`, agentType: `t${String(n).padStart(2, '0')}`,
    requests: [req({ model: `m${String(n).padStart(2, '0')}`, ttl: '1h', write: (25 - n) * 100_000 })],
  }))
  const found = analysis(runs)
  for (const [list, prefix] of [[found.models, 'm'], [found.types, 't'], [found.folders, '/p/']] as const) {
    expect(list.rows.map(row => row.name)).toEqual(Array.from({ length: 20 }, (_, n) => `"${prefix}${String(n).padStart(2, '0')}"`))
    expect([list.rest.rows, list.rest.cost]).toEqual([5, 120_000_000])
  }
})

test('raw model and agent names stay separate after cleaning, and ties use code units', () => {
  const runs = ['z', 'ä', 'a\nb', 'a?b', 'unknown'].map(name => run({ kind: 'helper', agentType: name, requests: [req({ model: name, write: 1 })] }))
  const found = analysis(runs)
  for (const list of [found.models, found.types]) expect(list.rows.map(row => row.name)).toEqual(['"a?b"', '"a?b"', '"unknown"', '"z"', '"ä"'])
})

test('each kind keeps its own model and folder row even when the name is shared', () => {
  const same = [U('/p/a'), U('/p/a', 1, HEADLESS), H('/p/a', 1, HEADLESS), U('/p/a', 1, HELPER)]
  const found = analysis(same)
  for (const list of [found.models, found.folders]) {
    expect(list.rows.map(row => [row.kind, row.runs])).toEqual([
      ['headless-1h', { '5m': 0, '1h': 1 }],
      ['main', { '5m': 1, '1h': 0 }],
      ['headless-5m', { '5m': 1, '1h': 0 }],
      ['helpers', { '5m': 1, '1h': 0 }],
    ])
  }
})

test('folders that clean to the same name still have separate rows', () => {
  const found = analysis([U('/p/a\nb'), U('/p/a?b')])
  expect(found.folders.rows.map(row => [row.name, row.runs])).toEqual([
    ['"/p/a?b"', { '5m': 1, '1h': 0 }],
    ['"/p/a?b"', { '5m': 1, '1h': 0 }],
  ])
})

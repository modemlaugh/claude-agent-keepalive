// docs/design.md, "The file of numbers": a line of JSON for the audit, then one for each run.
import { describe, expect, test } from 'claude-code/testing'
import { analysisOf, measureRuns, numbersOf, runsOf } from '../hooks/core/optimize'
import type { Log, Run } from '../hooks/core/optimize'
import { K, T, U, places, read, req, row, run } from './optimize-fixtures'

const AUDIT = { until: Date.parse('2026-12-22T12:00:00.000Z'), days: 30 }

/** the file's first line for this many runs */
const first = (runs: number) => `{"audit":"2026-12-22T12:00:00.000Z","days":30,"runs":${runs},"part":1,"parts":1}\n`

/** the text of the file for these logs */
const fileOf = (...logs: Log[]) => numbersOf(runsOf(logs).runs, places, AUDIT).join('')

/** the lines of the runs, each parsed: all but the first */
const lines = (text: string) =>
  text
    .split('\n')
    .slice(1)
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line))
const linesOf = (...runs: Run[]) => lines(numbersOf(runs, places, AUDIT).join(''))

describe('The file of numbers', () => {
  test('is the two lines of the design, from the logs on', () => {
    const main = read('p/s.jsonl', row('A', 0, { w: 100_000 }), row('B', 600, { w: 100_000 }))
    const agent = 'code-reviewer'
    const helper = read(
      'p/s/subagents/a.jsonl',
      row('C', 0, { w: 100_000, agent }),
      row('D', 600, { r: 100_000, agent }),
      row('E', 1200, { w: 100_000, agent }),
    )
    expect(fileOf(main, helper)).toBe(
      first(2) +
        '{"kind":"main","ttl":"5m","start":"2026-12-01T00:00:00.000Z","end":"2026-12-01T00:10:00.000Z","days":["2026-12-01"],"folder":"/p/a","requests":2,"waits":1,"lostWaits":1,"lostTokens":100000,"costs":{"asItWas":250000,"fiveMinutes":250000,"oneHour":205000},"models":[{"model":"claude-opus-5-6","readPrice":0.05,"isAssumed":false,"requests":2,"read":0,"write5m":200000,"write1h":0,"more5m":0,"more1h":-100000}]}\n' +
        '{"kind":"helper","ttl":"5m","start":"2026-12-01T00:00:00.000Z","end":"2026-12-01T00:20:00.000Z","days":["2026-12-01"],"folder":"/p/a","agentType":"code-reviewer","requests":3,"waits":2,"lostWaits":1,"lostTokens":100000,"costs":{"asItWas":265000,"fiveMinutes":375000,"oneHour":210000,"withPings":155000},"models":[{"model":"claude-opus-5-6","readPrice":0.05,"isAssumed":false,"requests":3,"read":100000,"write5m":200000,"write1h":0,"more5m":100000,"more1h":-100000,"morePings":-100000,"pinged":400000,"pingedThen":200000}]}\n',
    )
  })

  test('has its first line alone with no run', () => {
    expect(numbersOf([], places, AUDIT)).toEqual([first(0)])
  })

  test('has its lines in the order of the runs, a log\'s helper run last', () => {
    const found = lines(
      fileOf(
        read('b.jsonl', row('B', 0, { w: 9, cwd: '/p/b' })),
        read('a.jsonl', row('S', 0, { w: 9, side: true, cwd: '/p/h' }), row('A', 1, { w: 9 })),
      ),
    )
    expect(found.map((line) => [line.kind, line.folder])).toEqual([
      ['main', '/p/a'],
      ['helper', '/p/h'],
      ['main', '/p/b'],
    ])
  })

  test('has for a run on one hour what it wrote there', () => {
    const [line] = linesOf(K('/p/a'))
    expect(line.costs).toStrictEqual({ asItWas: 205_000, fiveMinutes: 250_000, oneHour: 205_000 })
    const [model] = line.models
    expect([model.write5m, model.write1h, model.read, model.more5m, model.more1h]).toEqual([0, 100_000, 100_000, 100_000, 0])
    for (const key of ['morePings', 'pinged', 'pingedThen']) expect(key in model, key).toBe(false)
    expect('agentType' in line).toBe(false)
  })

  test('has for a run with two models the sums of each', () => {
    const two = run({ requests: [req({ write: 100_000 }), req({ model: 'claude-fable-5-2', write: 50_000 })] })
    const [line] = linesOf(two)
    expect(line.models.map((m: { model: string; write5m: number; readPrice: number }) => [m.model, m.write5m, m.readPrice])).toEqual([
      ['claude-opus-5-6', 100_000, 0.05],
      ['claude-fable-5-2', 50_000, 0.025],
    ])
    expect([line.costs.asItWas, line.costs.oneHour]).toEqual([187_500, 300_000])
  })

  test('keeps apart what a run wrote on each lifetime, for each model', () => {
    const short = (model = 'claude-opus-5-6') => req({ ttl: '5m', model, write: 100_000 })
    const hour = (model = 'claude-opus-5-6') => req({ ttl: '1h', model, write: 50_000 })
    const written = (ttl: Run['ttl'], ...requests: Run['requests']) => {
      const [line] = linesOf(run({ ttl, requests }))
      return [line.ttl, ...line.models.map((m: { write5m: number; write1h: number }) => [m.write5m, m.write1h])]
    }
    expect(written('1h', short(), hour())).toEqual(['1h', [100_000, 50_000]])
    expect(written('5m', hour(), short())).toEqual(['5m', [100_000, 50_000]])
    expect(written('1h', short(), hour('claude-fable-5-2'))).toEqual(['1h', [100_000, 0], [0, 50_000]])
  })

  test('keeps the fraction of a cost', () => {
    expect(linesOf(run({ requests: [req({ write: 1_000, read: 1 })] }))[0].costs.asItWas).toBe(1250.05)
  })

  test('has each name as the report has it, without quotes and with its bar as it is', () => {
    const found = linesOf(
      U('/home/u/w|x'),
      U('/tmp/x'),
      U(undefined),
      U('/p/a"b', 1, { kind: 'helper' }),
      run({ requests: [req({ model: undefined, write: 1 })] }),
    )
    expect(found.map((line) => line.folder)).toEqual(['~/w|x', 'temporary folders', null, "/p/a'b", '/p/a'])
    expect([found[3].agentType, 'agentType' in found[3]]).toEqual([null, true])
    expect([found[4].models[0].model, found[4].models[0].isAssumed]).toEqual([null, true])
  })

  test('writes two spellings of a folder on a drive as the report does', () => {
    expect(linesOf(U('c:/p/Work'), U('C:/P/WORK')).map((line) => line.folder)).toEqual(['C:/P/WORK', 'C:/P/WORK'])
  })

  test('has no message id and no log path', () => {
    const text = fileOf(read('-p-SHOWN/s.jsonl', row('msg-SHOWN', 0, { w: 9 })))
    expect(lines(text).length).toBe(1)
    expect(text).not.toContain('SHOWN')
  })
})

test('a line has each day of its run once, the first one first, over all of its models', () => {
  const at = (day: number, model?: string) => req({ start: T + day * 86_400_000, write: 1, ...(model ? { model } : {}) })
  const [line] = linesOf(run({ requests: [at(4), at(0), at(2, 'other'), at(0.5), at(4.5, 'other')] }))
  expect(line.days).toEqual(['2026-12-01', '2026-12-03', '2026-12-05'])
})

test('every exported name is cleaned and cut by code points, with no extra fields', () => {
  for (const raw of ['a\u0000b\u200ec\ud800d\u2028e\u2029f"g|h', '😀'.repeat(201), '/home/u/name']) {
    const shown = raw.startsWith('😀') ? '😀'.repeat(99) + '…' + '😀'.repeat(100) : raw.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '?').replaceAll('"', "'")
    const [line] = linesOf(run({ kind: 'helper', folder: raw, agentType: raw, requests: [req({ model: raw, write: 1 })] }))
    expect(line.folder).toBe(shown.replace('/home/u/', '~/'))
    expect(line.agentType).toBe(shown)
    expect(line.models[0].model).toBe(shown)
    expect(Object.keys(line)).toEqual(['kind', 'ttl', 'start', 'end', 'days', 'folder', 'agentType', 'requests', 'waits', 'lostWaits', 'lostTokens', 'costs', 'models'])
    expect(Object.keys(line.models[0])).toEqual(['model', 'readPrice', 'isAssumed', 'requests', 'read', 'write5m', 'write1h', 'more5m', 'more1h', 'morePings', 'pinged', 'pingedThen'])
  }
})

test('the rows and file use one set of summaries, owned by this call alone', () => {
  let reads = 0
  const request = req({ write: 100_000 })
  Object.defineProperty(request, 'read', { get() { reads++; return 1000 } })
  const runs = [run({ requests: [request] })]
  const measured = measureRuns(runs, places)
  const counted = reads
  const file = measured.numbers(AUDIT)
  const analysis = measured.analysis()
  expect(reads).toBe(counted)
  expect(file).toEqual(numbersOf(runs, places, AUDIT))
  expect(analysis).toEqual(analysisOf(runs, places))
  request.write = 200_000
  expect(numbersOf(runs, places, AUDIT)).not.toEqual(file)
  expect(analysisOf(runs, places).kinds[0]!.now).toBe(10_002_000)
})

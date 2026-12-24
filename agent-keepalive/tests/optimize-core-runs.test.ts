// docs/design.md, "Runs": the logs to the runs, with their kinds, the log that
// owns each request, the lifetimes and the waits.
import { describe, expect, test } from 'claude-code/testing'
import { analysisOf, runsOf } from '../hooks/core/optimize'
import type { Log, Run } from '../hooks/core/optimize'
import { T, places, read, row } from './optimize-fixtures'

const ids = (run: Run) => run.requests.map((r) => r.id)
const ttls = (run: Run) => run.requests.map((r) => r.ttl)
const runs = (...logs: Log[]) => runsOf(logs).runs
/** the one run of one log with these lines */
const one = (...lines: string[]) => {
  const all = runs(read('p/s.jsonl', ...lines))
  expect(all.length).toBe(1)
  return all[0]!
}

describe('The kinds of runs', () => {
  test('a log started from the terminal is a main conversation', () => {
    expect(one(row('A', 0, { w: 9 }))).toEqual({
      path: 'p/s.jsonl',
      kind: 'main',
      ttl: '5m',
      start: T,
      end: T,
      folder: '/p/a',
      requests: [{ id: 'A', start: T, ttl: '5m', model: 'claude-opus-5-6', read: 0, write: 9 }],
    })
  })

  test('an entrypoint that starts with sdk is a headless run', () => {
    const logs = ['sdk-cli', 'sdk-ts', 'sdk'].map((entrypoint, i) =>
      read(`p/${i}.jsonl`, row(`A${i}`, 0, { w: 9, entrypoint })),
    )
    expect(runsOf(logs).runs.map((r) => r.kind)).toEqual(['headless', 'headless', 'headless'])
  })

  test('a log under a subagents folder is a helper\'s', () => {
    const logs = ['p/s/subagents/x.jsonl', 'p/s/subagents/deep/x.jsonl'].map((path, i) => read(path, row(`A${i}`, 0, { w: 9 })))
    expect(runsOf(logs).runs.map((r) => r.kind)).toEqual(['helper', 'helper'])
  })

  test('only a folder with exactly that name counts', () => {
    const logs = ['p/Subagents/x.jsonl', 'p/my-subagents/x.jsonl', 'p/subagents', 'p/subagents.jsonl'].map((path, i) =>
      read(path, row(`A${i}`, 0, { w: 9 })),
    )
    expect(runsOf(logs).runs.map((r) => r.kind)).toEqual(['main', 'main', 'main', 'main'])
  })

  test('a sidechain request in another log is a helper\'s', () => {
    expect(one(row('A', 0, { side: true, w: 9 })).kind).toBe('helper')
  })

  test('a log with rows of two kinds gives two runs, each with its own requests', () => {
    const all = runs(read('p/s.jsonl', row('A', 0, { w: 2000 }), row('S', 100, { side: true, w: 9 }), row('B', 400, { r: 2000 })))
    expect(all.map((r) => [r.kind, ids(r)])).toEqual([
      ['main', ['A', 'B']],
      ['helper', ['S']],
    ])
    expect(all[0]!.requests[1]!.wait?.ms).toBe(400_000)
    expect(all[1]!.requests[0]!.wait).toBe(undefined)
  })

  test('an id with rows of two kinds in one log is one helper request', () => {
    const run = one(row('A', 0, { side: false, w: 9 }), row('A', 1, { side: true, w: 9 }))
    expect([run.kind, ids(run)]).toEqual(['helper', ['A']])
  })

  test('the first request alone decides the kind', () => {
    for (const [a, b, kind] of [
      [undefined, 'sdk-cli', 'main'],
      ['cli', 'sdk-cli', 'main'],
      [undefined, undefined, 'main'],
    ])
      expect(one(row('A', 0, { w: 9, entrypoint: a }), row('B', 1, { w: 9, entrypoint: b })).kind, `${a} ${b}`).toBe(kind)
  })

  test('the first request alone gives the folder', () => {
    for (const [a, b, folder] of [
      [undefined, '/p/b', undefined],
      ['/p/a', '/p/b', '/p/a'],
      [undefined, undefined, undefined],
    ])
      expect(one(row('A', 0, { w: 9, cwd: a }), row('B', 1, { w: 9, cwd: b })).folder, `${a} ${b}`).toBe(folder)
  })

  test('the first is the first by time, not by its place in the log', () => {
    const run = one(row('B', 5, { cwd: '/p/b', w: 9 }), row('A', 1, { cwd: '/p/a', w: 9 }))
    expect(run.folder).toBe('/p/a')
    expect(ids(run)).toEqual(['A', 'B'])
  })

  test('requests with one start are in the order of the log', () => {
    expect(ids(one(row('B', 1, { w: 9 }), row('A', 1, { w: 9 })))).toEqual(['B', 'A'])
  })
})

describe('The agent type and the time of a run', () => {
  const helper = (...lines: string[]) => runs(read('p/s/subagents/x.jsonl', ...lines))[0]!

  test('a helper\'s run has the agent type of its first request', () => {
    expect(helper(row('B', 5, { w: 9, agent: 'b' }), row('A', 1, { w: 9, agent: 'a' })).agentType).toBe('a')
  })

  test('a helper\'s run whose first request names no type has none, also when a later one does', () => {
    const run = helper(row('A', 0, { w: 9 }), row('B', 1, { w: 9, agent: 'b' }))
    expect([run.kind, run.agentType]).toEqual(['helper', undefined])
  })

  test('a main conversation and a headless run have no agent type, whatever their rows say', () => {
    const all = ['cli', 'sdk-cli'].map((entrypoint) => one(row('A', 0, { w: 9, entrypoint, agent: 'x' })))
    expect(all.map((run) => [run.kind, run.agentType])).toEqual([
      ['main', undefined],
      ['headless', undefined],
    ])
  })

  test('a run starts at its first request and ends at the latest end', () => {
    const run = one(row('A', 10, { w: 9 }), row('B', 20, { w: 9 }), row('A', 90, { w: 9 }))
    expect([run.start, run.end]).toEqual([T + 10_000, T + 90_000])
  })
})

describe('A request in several logs counts once', () => {
  const l1 = () => read('a/x.jsonl', row('A', 0, { w: 2000 }), row('B', 400, { r: 2000, w: 10 }))
  const l2 = () => read('b/y.jsonl', row('A', 0, { w: 2000 }), row('B', 400, { r: 2000, w: 10 }), row('C', 800, { r: 2010 }))

  test('with its wait, in the log with the smallest path', () => {
    const [first, second] = runs(l1(), l2())
    expect(ids(first!)).toEqual(['A', 'B'])
    expect(first!.requests[1]!.wait?.ms).toBe(400_000)
    expect(ids(second!)).toEqual(['C'])
    expect(second!.requests[0]!.wait).toEqual({ ms: 400_000, cached: 2010, before: '5m', isLost: false, lost: 0 })
  })

  test('whatever the order in which the logs are read', () => {
    expect(runsOf([l2(), l1()])).toEqual(runsOf([l1(), l2()]))
    expect(runs(l2(), l1()).map((r) => [r.path, ids(r)])).toEqual([
      ['a/x.jsonl', ['A', 'B']],
      ['b/y.jsonl', ['C']],
    ])
  })

  test('the log whose own first row is the oldest owns it, before the path counts', () => {
    const logs = [
      read('b/y.jsonl', row('A', 300, { w: 9 }), row('B', 400, { w: 9 })),
      read('a/x.jsonl', row('B', 400, { w: 9 }), row('C', 500, { w: 9 })),
    ]
    for (const order of [logs, [...logs].reverse()])
      expect(runsOf(order).runs.map((r) => [r.path, ids(r)])).toEqual([
        ['a/x.jsonl', ['C']],
        ['b/y.jsonl', ['A', 'B']],
      ])
  })

  test('also when the two logs are of two kinds', () => {
    const logs = [read('a/s/subagents/z.jsonl', row('A', 0, { w: 9 })), read('a/s.jsonl', row('A', 0, { w: 9 }))]
    for (const order of [logs, [...logs].reverse()])
      expect(runsOf(order).runs.map((r) => [r.path, r.kind, ids(r)])).toEqual([['a/s.jsonl', 'main', ['A']]])
  })

  test('a log whose requests are all owned elsewhere is no run, and is not one that never wrote', () => {
    const owner = read('a/x.jsonl', row('A', 0, { w: 2000 }), row('B', 400, { r: 2000, w: 10 }), row('R', 500, { r: 9 }))
    const all = runsOf([owner, read('c/z.jsonl', row('A', 0, { w: 2000 })), read('d/z.jsonl', row('R', 500, { r: 9 }))])
    expect(all.runs.map((r) => r.path)).toEqual(['a/x.jsonl'])
    expect(all.neverWrote).toBe(0)
  })

  test('a resumed session starts with the first request that it owns', () => {
    const [first, second] = runs(l1(), l2())
    expect([first!.path, first!.start]).toEqual(['a/x.jsonl', T])
    expect([second!.path, second!.start]).toEqual(['b/y.jsonl', T + 800_000])
  })

  test('a copy that is older than the window does not own it', () => {
    const all = runs(read('a/x.jsonl', row('A', -1, { w: 9 })), read('b/y.jsonl', row('A', 0, { w: 9 })))
    expect(all.map((r) => r.path)).toEqual(['b/y.jsonl'])
  })
})

describe('The lifetimes', () => {
  test('a write to the one-hour cache gives 1h, any other write 5m', () => {
    const noSplit = { cache_creation_input_tokens: 9 }
    for (const [over, ttl] of [
      [{ w: 9, h: 9 }, '1h'],
      [{ w: 9, h: 1 }, '1h'],
      [{ w: 9, h: 0 }, '5m'],
      [{ usage: noSplit }, '5m'],
    ] as const)
      expect(ttls(one(row('A', 0, over))), JSON.stringify(over)).toEqual([ttl])
  })

  test('a request that wrote nothing has the lifetime of the one before it', () => {
    const run = one(row('A', 0, { w: 9, h: 9 }), row('B', 1, { r: 9 }), row('C', 2, { w: 9 }), row('D', 3, { r: 9 }))
    expect(ttls(run)).toEqual(['1h', '1h', '5m', '5m'])
    expect(run.ttl).toBe('5m')
  })

  test('requests that only read at the start have that of the first one after them that wrote', () => {
    const run = one(row('A', 0, { r: 9 }), row('B', 1, { r: 9 }), row('C', 2, { w: 9, h: 9 }), row('D', 3, { w: 9 }))
    expect(ttls(run)).toEqual(['1h', '1h', '1h', '5m'])
  })

  const copied = () =>
    runsOf([
      read('a/x.jsonl', row('A', 0, { w: 9, h: 9 })),
      read('b/y.jsonl', row('A', 0, { w: 9, h: 9 }), row('B', 10, { r: 9 })),
    ])

  test('a copied request gives its lifetime to the ones after it', () => {
    const second = copied().runs[1]!
    expect([second.path, ids(second), ttls(second), second.ttl]).toEqual(['b/y.jsonl', ['B'], ['1h'], '1h'])
    expect(copied().neverWrote).toBe(0)
  })

  test('a copied request gives its run the kind and the folder', () => {
    const all = runs(
      read('a/x.jsonl', row('A', 0, { w: 9 })),
      read('b/y.jsonl', row('A', 0, { w: 9 }), row('B', 10, { w: 9, entrypoint: 'sdk-cli', cwd: '/p/b' })),
    )
    expect([all[1]!.path, ids(all[1]!), all[1]!.kind, all[1]!.folder]).toEqual(['b/y.jsonl', ['B'], 'main', '/p/a'])
  })

  test('a run that never wrote is only counted', () => {
    expect(runsOf([read('p/s.jsonl', row('A', 0, { r: 9 }), row('B', 1, { r: 9 }))])).toEqual({ runs: [], neverWrote: 1 })
  })

  test('a log with no request is no run, and is in no count', () => {
    expect(runsOf([read('p/s.jsonl', '{"type":"user"}')])).toEqual({ runs: [], neverWrote: 0 })
    expect(runsOf([read('p/s.jsonl', row('A', 0, { w: 9 }))]).runs.length).toBe(1)
  })
})

describe('A wait', () => {
  /** the wait before the second of two requests */
  const waitOf = (...lines: string[]) => one(...lines).requests[1]!.wait
  const written = row('A', 0, { w: 2000 })

  test('is a gap of 300 s, and 1 ms less is none', () => {
    expect(waitOf(written, row('B', 300, { r: 2000 }))).toEqual({
      ms: 300_000,
      cached: 2000,
      before: '5m',
      isLost: false,
      lost: 0,
    })
    expect(waitOf(written, row('B', 299.999, { r: 2000 }))).toBe(undefined)
  })

  test('starts at the end of the first request', () => {
    const long = [written, row('A', 200, { w: 2000 })]
    expect(waitOf(...long, row('B', 400, { r: 2000 }))).toBe(undefined)
    expect(waitOf(...long, row('B', 500, { r: 2000 }))?.ms).toBe(300_000)
  })

  test('is none between two requests that overlap', () => {
    expect(waitOf(written, row('A', 400, { w: 2000 }), row('B', 300, { r: 2000 }))).toBe(undefined)
    // the first ends 400 s after the second starts: more than a wait's length, the wrong way round
    expect(waitOf(written, row('A', 700, { w: 2000 }), row('B', 300, { r: 2000 }))).toBe(undefined)
  })

  test('needs one model, which both requests name', () => {
    const b = (model: unknown) => row('B', 400, { r: 2000, model })
    expect(waitOf(written, b('claude-opus-4-1'))).toBe(undefined)
    expect(waitOf(row('A', 0, { w: 2000, model: undefined }), b(undefined))).toBe(undefined)
    expect(waitOf(row('A', 0, { w: 2000, model: undefined }), b('claude-opus-5-6'))).toBe(undefined)
    expect(waitOf(written, b('claude-opus-5-6'))?.ms).toBe(400_000)
  })

  test('needs more than 1,000 tokens in the cache, which uncached input is not', () => {
    const b = (r: number) => row('B', 400, { r })
    expect(waitOf(row('A', 0, { r: 400, w: 600 }), b(1000))).toBe(undefined)
    expect(waitOf(row('A', 0, { r: 400, w: 601 }), b(1001))?.cached).toBe(1001)
    expect(waitOf(row('A', 0, { r: 400, w: 600, i: 500 }), b(1000))).toBe(undefined)
  })

  test('needs a second request that sent at least half of them', () => {
    expect(waitOf(written, row('B', 400, { r: 400, w: 300, i: 299 }))).toBe(undefined)
    // lost, and the smaller of 2000 - 400 and 300
    expect(waitOf(written, row('B', 400, { r: 400, w: 300, i: 300 }))).toEqual({
      ms: 400_000,
      cached: 2000,
      before: '5m',
      isLost: true,
      lost: 300,
    })
  })

  test('is lost when less than half was read, not when half was', () => {
    const lost = (r: number, w: number) => {
      const wait = waitOf(written, row('B', 400, { r, w }))!
      return [wait.isLost, wait.lost]
    }
    expect(lost(999, 1001)).toEqual([true, 1001])
    expect(lost(1000, 1000)).toEqual([false, 0])
  })

  test('loses no more tokens than were in the cache', () => {
    expect(waitOf(written, row('B', 400, { w: 5000 }))?.lost).toBe(2000)
  })

  test('loses only what it did not read, in the report\'s tokens and in the cost at one hour', () => {
    // a part was read, and more was written than the rest of the cache
    const run = one(row('A', 0, { w: 100_000 }), row('B', 600, { r: 20_000, w: 85_000 }))
    expect(run.requests[1]!.wait?.lost).toBe(80_000)
    const [kind] = analysisOf([run], places).kinds
    // in fortieths: 80 for each written token and 2 for each read one, less 78 for each lost one
    expect([kind!.lostTokens, kind!.at['1h']]).toEqual([80_000, 8_600_000])
  })

  test('keeps the lifetime of the request before it', () => {
    const run = one(row('A', 0, { w: 2000, h: 2000 }), row('B', 400, { w: 2000 }))
    expect(run.requests[1]!.ttl).toBe('5m')
    expect(run.requests[1]!.wait?.before).toBe('1h')
  })

  test('the logs are left unchanged', () => {
    const logs = [
      read('b/y.jsonl', row('B', 5, { w: 9 }), row('A', 1, { w: 9 })),
      read('a/x.jsonl', row('A', 1, { w: 9 })),
    ]
    const before = JSON.stringify(logs)
    expect(runsOf(logs).runs.map((r) => [r.path, ids(r)])).toEqual([
      ['a/x.jsonl', ['A']],
      ['b/y.jsonl', ['B']],
    ])
    expect(JSON.stringify(logs)).toBe(before)
  })
})

test('a first row with an empty or a non-text field has none, whatever the later rows have', () => {
  for (const value of ['', { text: 'sdk-cli' }, ['sdk-cli']]) {
    const run = one(
      row('A', 5, { w: 9, entrypoint: value, cwd: value }),
      row('A', 1, { w: 9, entrypoint: 'sdk-cli', cwd: '/later' }),
      row('B', 9, { w: 9, entrypoint: 'sdk-cli', cwd: '/later' }),
    )
    expect([run.kind, run.folder]).toEqual(['main', undefined])
  }
})

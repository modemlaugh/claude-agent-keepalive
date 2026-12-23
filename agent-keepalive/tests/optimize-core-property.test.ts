// laws of the optimize command's core over random logs, each through the
// whole core: JSON lines, the reader, the runs and the costs.
import { expect, test } from 'claude-code/testing'
import { analysisOf, costNow, costOf, numbersOf, runsOf } from '../hooks/core/optimize'
import type { Choice, Log, Run } from '../hooks/core/optimize'
import { bytesOf, places, req, read, readPieces, row, run, wait } from './optimize-fixtures'

function random(seed: number) {
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  /** a whole number from `least` to `most` */
  const whole = (least: number, most: number) => least + Math.floor(next() * (most - least + 1))
  const pick = <T>(items: readonly T[]): T => items[whole(0, items.length - 1)]!
  return { next, whole, pick }
}

/** the read price of each model, in fortieths */
const PRICES: Record<string, number> = { 'claude-fable-5-2': 1, 'claude-opus-5-6': 2, 'claude-opus-4-1': 4 }
const MODELS = Object.keys(PRICES)
const GAPS = [1000, 299_999, 300_000, 300_001, 1_000_000, 3_599_999, 3_600_000, 3_600_001, 20_000_000]

test(
  'the cost at the lifetime of a run of one lifetime is what its cache did cost, 2000 runs',
  { timeoutMs: 300_000 },
  () => {
    const seed = 55
    const { next, whole, pick } = random(seed)
    const reached = new Map<string, number>()
    const count = (what: string) => reached.set(what, (reached.get(what) ?? 0) + 1)

    for (let number = 0; number < 2000; number++) {
      const ttl = next() < 0.5 ? '5m' : '1h'
      const entrypoint = next() < 0.5 ? 'cli' : 'sdk-cli'
      const model = pick(MODELS)
      const length = whole(1, 15)
      const readOnly = whole(0, 3)
      const requests = Array.from({ length }, (_, i) => {
        const r = pick([() => 0, () => whole(1, 2000), () => whole(1, 400_000)])()
        const w = i < readOnly || next() < 1 / 3 ? 0 : whole(1, 200_000)
        const own = next() < 0.1 ? pick(MODELS.filter((other) => other !== model)) : model
        return { r, w, i: whole(0, 3000), model: own }
      })
      if (requests.every((request) => request.w === 0)) requests.at(-1)!.w = 1000
      if (requests[0]!.w === 0) count('a run that starts with a request that only reads')

      const lines: string[] = []
      let oracle = 0
      let at = 0
      requests.forEach((request, i) => {
        at += pick(GAPS)
        const one = (ms: number, r: number, w: number, input: number) => {
          const h = ttl === '5m' || w === 0 ? 0 : next() < 0.5 ? w : whole(1, w)
          return row(`m${i}`, ms / 1000, { r, w, h, i: input, model: request.model, entrypoint })
        }
        // on one hour, all of a write or a part of it went to the one-hour cache
        lines.push(one(at, request.r, request.w, request.i))
        if (next() < 0.2) {
          at += whole(0, 5000)
          const w = whole(0, request.w)
          lines.push(one(at, whole(0, request.r), w, whole(0, request.i)))
        }
        oracle += (ttl === '1h' ? 80 : 50) * request.w + PRICES[request.model]! * request.r
      })
      if (next() < 0.05) lines.splice(whole(0, lines.length), 0, '{"type":"assistant","message":')

      const { runs } = runsOf([read('p/s.jsonl', ...lines)])
      const run = runs[0]!
      const got = [runs.length, run.kind, run.requests.length, costOf(run, ttl), costNow(run)]
      const want = [1, entrypoint === 'cli' ? 'main' : 'headless', length, oracle, oracle]
      if (got.join() !== want.join()) throw new Error(`seed ${seed}, run ${number} (${ttl}): got ${got}, want ${want}`)

      for (const { wait } of run.requests)
        if (wait) count(`${ttl}: a wait ${wait.isLost ? 'lost' : 'kept'}, ${wait.ms < 3_600_000 ? 'under' : 'from'} 60 minutes`)
    }

    // a generator that makes no waits proves nothing
    expect(reached.size).toBe(9)
    for (const [what, times] of reached) expect(times, what).toBeGreaterThan(20)
  },
)

/** a request as each of its copies has it */
const copy = (id: string, at: number, w: number, side: boolean, cwd: string) => row(id, at, { r: 2000, w, side, cwd })

test('any order of the logs gives the same runs, and each id counts once, 300 cases', { timeoutMs: 300_000 }, () => {
  const seed = 56
  const { next, whole, pick } = random(seed)
  let tied = 0
  let apart = 0
  for (let number = 0; number < 300; number++) {
    const pool = Array.from({ length: 8 }, (_, i) =>
      copy(`m${i}`, i * pick([1, 400]) + i, pick([0, 3000]), next() < 0.2, pick(['/p/a', '/p/b'])),
    )
    const paths = ['a/x.jsonl', 'b/y.jsonl', 'a/s/subagents/z.jsonl', 'a/s.jsonl', 'B/y.jsonl']
    const logs: Log[] = paths.slice(0, whole(2, 5)).map((path) => {
      const lines = pool.filter(() => next() < 0.5)
      return read(path, ...lines)
    })
    const starts = logs.map((log) => log.requests[0]?.start).filter((start) => start !== undefined)
    if (new Set(starts).size < starts.length) tied++
    else apart++

    const shuffled = [...logs]
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = whole(0, i)
      ;[shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]
    }
    const result = runsOf(logs)
    const owned = result.runs.flatMap((run: Run) => run.requests.map((request) => request.id))
    for (const other of [shuffled, [...logs].reverse()])
      if (JSON.stringify(runsOf(other)) !== JSON.stringify(result)) throw new Error(`seed ${seed}, case ${number}: the order counts`)
    if (new Set(owned).size !== owned.length) throw new Error(`seed ${seed}, case ${number}: an id counts twice`)
  }
  expect(tied).toBeGreaterThan(20)
  expect(apart).toBeGreaterThan(20)
})

test('any cut of a file\'s bytes gives the same log, 300 cases', { timeoutMs: 300_000 }, () => {
  const seed = 56
  const { next, whole, pick } = random(seed)
  let inside = 0
  for (let number = 0; number < 300; number++) {
    const text = () => Array.from({ length: whole(1, 12) }, () => pick(['a', 'é', '€', '😀'])).join('')
    const lines = Array.from({ length: whole(1, 6) }, (_, i) =>
      pick([() => row(`m${i % 4}`, i, { cwd: `/${text()}`, model: text(), w: i }), () => '', () => `{${text()}`]).call(null),
    )
    const bytes = bytesOf(lines.join('\n') + (next() < 0.5 ? '\n' : ''))
    const cuts = Array.from({ length: whole(1, 6) }, () => whole(0, bytes.length)).sort((a, b) => a - b)
    // a byte of the form 10xxxxxx goes on a character
    if (cuts.some((cut) => ((bytes[cut] ?? 0) & 0xc0) === 0x80)) inside++
    const uncut = JSON.stringify(readPieces(bytes, []))
    if (JSON.stringify(readPieces(bytes, cuts)) !== uncut) throw new Error(`seed ${seed}, case ${number}: cuts ${cuts}`)
  }
  expect(inside).toBeGreaterThan(20)
})

/** waits on both sides of 60 minutes, and of the give-up points of 12, 24 and 49 pings of 270 s each */
const WAITS = [300_000, 1_000_000, 3_240_000, 3_510_000, 3_599_999, 3_600_000, 6_480_000, 6_750_000, 13_230_000, 13_500_000]

/** 2000 runs of all kinds and lifetimes, and how often each side of each rule came in their waits */
function randomRuns(): { runs: Run[]; reached: Map<string, number> } {
  const { next, whole, pick } = random(57)
  const reached = new Map<string, number>()
  const count = (what: string) => reached.set(what, (reached.get(what) ?? 0) + 1)
  const runs = Array.from({ length: 2000 }, () => {
    const kind = pick(['main', 'headless', 'helper'] as const)
    const requests = Array.from({ length: whole(1, 8) }, (_, i) => {
      const model = pick([...MODELS, 'claude-example-9', undefined])
      const read = pick([() => 0, () => whole(1, 2000), () => whole(1, 400_000)])()
      const given = { ttl: pick(['5m', '1h'] as const), model, read, write: whole(0, 200_000) }
      if (i === 0 || next() < 0.5) return req(given)
      const ms = pick(WAITS)
      const before = pick(['5m', '1h'] as const)
      const cached = whole(1001, 400_000)
      const isLost = next() < 0.5
      const most = { 'claude-fable-5-2': 49, 'claude-opus-5-6': 24 }[model ?? ''] ?? 12
      count(isLost ? 'lost' : 'kept')
      count(`before ${before}`)
      count(ms < 3_600_000 ? 'under 60 minutes' : 'from 60 minutes')
      if (Math.floor(ms / 270_000) > most) count('past the give-up point')
      return req({ ...given, wait: wait({ ms, cached, before, isLost, lost: isLost ? whole(0, cached) : 0 }) })
    })
    return run({ kind, ttl: requests.at(-1)!.ttl, requests })
  })
  return { runs, reached }
}

type ModelLine = {
  readPrice: number
  read: number
  write5m: number
  write1h: number
  more5m: number
  more1h: number
  morePings?: number
  pinged?: number
  pingedThen?: number
}
type Line = {
  kind: Run['kind']
  ttl: Run['ttl']
  requests: number
  waits: number
  lostWaits: number
  lostTokens: number
  costs: { asItWas: number; fiveMinutes: number; oneHour: number; withPings?: number }
  models: ModelLine[]
}
const fileOf = (runs: Run[]): Line[] =>
  numbersOf(runs, places, { until: 0, days: 30 }).join('')
    .split('\n')
    // the first line is the audit's
    .slice(1)
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line))

test('the token sums of a line give its costs, 2000 runs', { timeoutMs: 300_000 }, () => {
  const { runs, reached } = randomRuns()
  const lines = fileOf(runs)
  expect(lines.length).toBe(2000)
  let both = 0
  lines.forEach((line, number) => {
    const one = runs[number]!
    if (new Set(one.requests.map((request) => request.ttl)).size === 2) both++
    // the token sums against the requests themselves, model by model
    const models = [...new Set(one.requests.map((request) => request.model))]
    const summed = models.map((model) => {
      const mine = one.requests.filter((request) => request.model === model)
      const total = (of: (request: Run['requests'][number]) => number) => mine.reduce((sum, request) => sum + of(request), 0)
      return [total((r) => (r.ttl === '5m' ? r.write : 0)), total((r) => (r.ttl === '1h' ? r.write : 0)), total((r) => r.read)]
    })
    const written = line.models.map((m) => [m.write5m, m.write1h, m.read])
    if (written.join() !== summed.join()) throw new Error(`run ${number}: the file has ${written}, the requests ${summed}`)
    /** the design's formula, in fortieths */
    const priced = (write: number, more: (m: ModelLine) => number, pings: (m: ModelLine) => number) =>
      line.models.reduce(
        (total, m) => total + write * (m.write5m + m.write1h + more(m)) + m.readPrice * 40 * (m.read - more(m) + pings(m)),
        0,
      )
    const none = () => 0
    const choices: [Choice, number, number][] = [
      ['5m', priced(50, (m) => m.more5m, none), line.costs.fiveMinutes],
      ['1h', priced(80, (m) => m.more1h, none), line.costs.oneHour],
    ]
    if (line.kind === 'helper')
      choices.push(['pings', priced(50, (m) => m.morePings!, (m) => m.pinged!), line.costs.withPings!])
    const asItWas =
      line.ttl === '1h' ? choices[1]![1] : line.kind === 'helper' ? priced(50, none, (m) => m.pingedThen!) : choices[0]![1]
    for (const [choice, formula, written] of choices)
      if (formula !== costOf(one, choice) || written * 40 !== formula)
        throw new Error(`run ${number}, ${choice}: formula ${formula}, costOf ${costOf(one, choice)}, file ${written}`)
    if (asItWas !== costNow(one) || line.costs.asItWas * 40 !== asItWas)
      throw new Error(`run ${number}, as it was: formula ${asItWas}, costNow ${costNow(one)}, file ${line.costs.asItWas}`)
  })
  expect(both).toBeGreaterThan(20)
  expect(reached.size).toBe(7)
  for (const [what, times] of reached) expect(times, what).toBeGreaterThan(20)
})

test('the lines add up to the rows of the kinds, 2000 runs', { timeoutMs: 300_000 }, () => {
  const { runs } = randomRuns()
  const lines = fileOf(runs)
  const { kinds } = analysisOf(runs, places)
  expect(kinds.map((kind) => kind.kind)).toEqual(['main', 'headless-5m', 'headless-1h', 'helpers'])
  for (const kind of kinds) {
    const mine = lines.filter((line) =>
      kind.kind === 'helpers' ? line.kind === 'helper' : kind.kind === 'main' ? line.kind === 'main' : kind.kind === `headless-${line.ttl}` && line.kind === 'headless',
    )
    const total = (of: (line: Line) => number) => mine.reduce((sum, line) => sum + of(line), 0)
    expect(mine.length).toBe(kind.runs['5m'] + kind.runs['1h'])
    expect([total((l) => l.requests), total((l) => l.waits), total((l) => l.lostWaits), total((l) => l.lostTokens)]).toEqual([
      kind.requests,
      kind.waits,
      kind.lostWaits,
      kind.lostTokens,
    ])
    // each cost back in fortieths before the sum, so that no fraction is added
    expect([
      total((l) => l.costs.asItWas * 40),
      total((l) => l.costs.fiveMinutes * 40),
      total((l) => l.costs.oneHour * 40),
      total((l) => (l.costs.withPings ?? 0) * 40),
    ]).toEqual([kind.now, kind.at['5m'], kind.at['1h'], kind.at.pings ?? 0])
  }
})

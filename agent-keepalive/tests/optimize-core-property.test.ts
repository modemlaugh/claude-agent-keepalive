// laws of the optimize command's core over random logs, each through the
// whole core: JSON lines, the reader, the runs and the costs.
import { expect, test } from 'claude-code/testing'
import { costNow, costOf, runsOf } from '../hooks/core/optimize'
import type { Log, Run } from '../hooks/core/optimize'
import { bytesOf, read, readPieces, row } from './optimize-fixtures'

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

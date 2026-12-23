import { expect, test } from 'claude-code/testing'
import { numbersOf } from '../hooks/core/optimize'
import { T, places, req, run } from './optimize-fixtures'

for (const name of ['a', '界😀'.repeat(100)]) test(`parts keep whole lines and UTF-8 bytes with ${name.length} name units`, { timeoutMs: 300_000 }, () => {
  const runs = Array.from({ length: 12000 }, (_, n) => run({ folder: `/p/${n}/${name}`, requests: [req({ model: name, write: n + 1 })] }))
  const parts = numbersOf(runs, places, { until: T, days: 30 })
  expect(Array.isArray(parts)).toBe(true)
  expect(parts.length).toBeGreaterThan(1)
  const found = parts.flatMap((text, n) => {
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(4_194_304)
    expect(text.endsWith('\n')).toBe(true)
    const lines = text.trimEnd().split('\n').map(line => JSON.parse(line))
    expect(lines.shift()).toEqual({ audit: new Date(T).toISOString(), days: 30, runs: 12000, part: n + 1, parts: parts.length })
    return lines
  })
  expect(found.map(line => line.models[0].write5m)).toEqual(runs.map((_, n) => n + 1))
})

test('an audit without a run has one part', () => {
  const parts = numbersOf([], places, { until: T, days: 1 })
  expect(parts).toEqual([JSON.stringify({ audit: new Date(T).toISOString(), days: 1, runs: 0, part: 1, parts: 1 }) + '\n'])
})

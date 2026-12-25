import { expect, test } from 'claude-code/testing'
import { analysisOf, reportText } from '../hooks/core/optimize'
import { T, U, places, req, run } from './optimize-fixtures'

test('the hidden models name each assumed price once, in cost order, with a bounded sentence', () => {
  const runs = Array.from({ length: 45 }, (_, n) => run({ requests: [req({ model: `m${String(n).padStart(2, '0')}`, write: (45 - n) * 100_000 })] }))
  runs.push(run({ kind: 'helper', requests: [req({ model: 'm44', write: 1 })] }))
  const analysis = analysisOf(runs, places)
  expect(analysis.models.rest.assumed).toEqual(Array.from({ length: 25 }, (_, n) => `"m${n + 20}"`))
  const text = reportText({ days: 30, since: T, until: T, logs: 46, unread: { logs: 0, folders: 0, rows: 0 }, neverWrote: 0, analysis, force: { isOff: false, main: { level: 'default' }, others: { level: 'default' }, unread: [] }, places })
  expect(text).toContain('The read price of these is assumed, 0.1: ' + Array.from({ length: 20 }, (_, n) => `"m${n + 20}"`).join(', ') + ' and 5 more.')
  expect(text).not.toContain('"m44"')
})

test('with 20 hidden assumed prices the sentence names them all and counts no more', () => {
  const runs = Array.from({ length: 40 }, (_, n) => run({ requests: [req({ model: `m${n + 10}`, write: (40 - n) * 100_000 })] }))
  const text = reportText({ days: 30, since: T, until: T, logs: 40, unread: { logs: 0, folders: 0, rows: 0 }, neverWrote: 0, analysis: analysisOf(runs, places), force: { isOff: false, main: { level: 'default' }, others: { level: 'default' }, unread: [] }, places })
  expect(text).toContain('The read price of these is assumed, 0.1: ' + Array.from({ length: 20 }, (_, n) => `"m${n + 30}"`).join(', ') + '.\n')
})

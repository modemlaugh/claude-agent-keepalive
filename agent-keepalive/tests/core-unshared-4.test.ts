import { test, expect } from 'claude-code/testing'
import { mergeUnshared } from '../hooks/core'
import { config } from './core-fixtures'

test('merge drops malformed entries and observations individually', () => {
  const seen = [{ id: 'ok', at: 100, zero: false }, null, {}, { id: '', at: 100, zero: true }, { id: 'a', at: Infinity, zero: true }, { id: 'b', at: 100, zero: 1 }]
  expect(mergeUnshared([null, {}, { type: 1, seen }, { type: 'a', seen: {} }, { type: 'z', seen }] as never, undefined, { now: 100, config: config() })).toEqual([{ type: 'z', seen: [seen[0]] }])
})

const valid = { id: 'p', at: 100, zero: true }
for (const [field, value] of [['id', 1], ['id', ''], ['at', Infinity], ['zero', 1]] as const) {
  test(`malformed observation ${field}=${value} is dropped alone`, () => {
    expect(mergeUnshared([{ type: 'x', seen: [{ ...valid, [field]: value }] }] as never, [], { now: 100, config: config() })).toEqual([])
  })
}

test('merge returns independent observations as well as leaving input order intact', () => {
  const input = [{ type: 'x', seen: [{ ...valid }] }]
  const output = mergeUnshared(input, input, { now: 100, config: config() })
  output[0]!.seen[0]!.zero = false
  expect(input[0]!.seen[0]!.zero).toBe(true)
})

import { fresh, calibration, T0, DUE, helper, wholePing, REWRITTEN, lines } from './core-fixtures'

test('U28-2 unshared calibrate lines have the fields required for calibrate', () => {
  const r = wholePing(fresh(calibration({ unshared: [{ type: 'restricted', seen: [{ id: 'seed', at: T0, zero: true }] }] })), T0 + DUE,
    [{ ...helper('a', T0), type: 'restricted' }], 'p', T0 + DUE + 1000, REWRITTEN)
  const line = lines(r.logs, 'calibrate', 'unshared')[0]!
  expect(line.pingAfterMs).toBe(r.state.calibration.pingAfterMs)
  expect(line.fromMs).toBe(270000)
})

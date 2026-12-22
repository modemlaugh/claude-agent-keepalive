// docs/design.md, "A ping's life" (the result and the deadline), "A ping's
// outcome" and "Edge cases" ("Results", "The deadline"): what a call that
// resolved says of its ping, and what the core does with it.
import { describe, expect, test } from 'claude-code/testing'
import { pingSettled, readResult } from '../hooks/core'
import type { AgentView, CoreState, PingResult, Usage } from '../hooks/core'
import {
  MODEL,
  OTHER_MODEL,
  PARTLY_SMALL,
  REUSED,
  REWRITTEN,
  UNCACHED,
  config,
  copy,
  fail,
  fresh,
  helper,
  launchOne,
  lines,
  near,
  one,
  tickAt,
  usage,
} from './core-fixtures'

const A = [helper('helper-a', 1_000_000)]
const PING = 'helper-a@1270000'
const ZEROS = usage({ read: 0, write: 0, input: 0 })

/** the ping of `A`, launched at 1270000 */
const launched = (agents: readonly AgentView[] = A) => launchOne(fresh(), 1_270_000, agents)

/** a result of that ping, whose call started at 1271000 and resolved at 1272000 */
const settled = (state: CoreState, result: PingResult, requestAt = 1_271_000, at = 1_272_000) =>
  pingSettled(state, { id: PING, result, requestAt, at, config: config() })

describe('readResult', () => {
  const U = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }

  test('readResult reads an answered result and an empty reply with one usage as the same ping', () => {
    const expected = { ran: true, usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }, model: 'm' }
    expect(readResult({ isAnswered: true, text: 'ok', usage: { ...U, extra: 9 }, model: 'm' })).toEqual(expected)
    expect(readResult({ isAnswered: false, reason: 'empty-reply', usage: { ...U, extra: 9 }, model: 'm' })).toEqual(expected)
  })

  const { output_tokens: _, ...oneMissing } = U
  for (const [name, result] of [
    ['undefined', undefined],
    ['null', null],
    ['a string', 'ok'],
    ['a number', 7],
    ['a list', []],
    ['an empty object', {}],
    ['a result with no reason', { isAnswered: false }],
    ['a reason it does not know', { isAnswered: false, reason: 'refusal', usage: U }],
    ["isAnswered: 'true'", { isAnswered: 'true', usage: U }],
    ['an answered result with no usage', { isAnswered: true, text: 'ok' }],
    ['an empty reply with no usage', { isAnswered: false, reason: 'empty-reply' }],
    ['a null usage', { isAnswered: true, usage: null }],
    ['a usage with one count missing', { isAnswered: true, usage: oneMissing }],
    ["a count of '5'", { isAnswered: true, usage: { ...U, input_tokens: '5' } }],
    ['a count of NaN', { isAnswered: true, usage: { ...U, output_tokens: Number.NaN } }],
    ['a count of Infinity', { isAnswered: true, usage: { ...U, cache_read_input_tokens: Number.POSITIVE_INFINITY } }],
    ['a count of -1', { isAnswered: true, usage: { ...U, cache_creation_input_tokens: -1 } }],
  ] as [string, unknown][]) {
    test(`readResult reads ${name} as failed, other`, () => {
      expect(readResult(result)).toEqual({ ran: false, reason: 'other' })
    })
  }
})

describe('A ping that ran', () => {
  for (const [name, u, outcome] of [
    ['a reused', REUSED, 'reused'],
    ['a rewritten', REWRITTEN, 'rewritten'],
    ['an uncached', UNCACHED, 'uncached'],
    ['a partly read', PARTLY_SMALL, 'partly'],
  ] as [string, Usage, string][]) {
    test(`an answered result and an empty reply with ${name} usage both give the outcome ${outcome}`, () => {
      const a = launched()
      const answered = settled(a.state, readResult({ isAnswered: true, text: 'ok', usage: u, model: MODEL }))
      const empty = settled(a.state, readResult({ isAnswered: false, reason: 'empty-reply', usage: u, model: MODEL }))
      expect(one(lines(answered.logs, 'ping')).outcome).toBe(outcome)
      expect(answered.state.pings).toEqual({})
      expect(empty).toEqual(answered)
    })
  }

  test("after a reused ping the next ping time counts from the ping's start, not from its launch or its result", () => {
    const r = settled(launched().state, { ran: true, usage: REUSED }, 1_274_000, 1_279_000)
    expect(r.state.helpers['helper-a']?.base).toBe(1_274_000)
    expect(r.state.calibration.delays).toEqual([4_000])
    // from the launch it would be due at 1540000, from the result at 1549000
    const before = tickAt(r.state, 1_543_999, A)
    expect(before.launches).toEqual([])
    expect(tickAt(before.state, 1_544_000, A).launches).toEqual([{ id: 'helper-a@1544000', helperId: 'helper-a' }])
  })

  for (const [name, helperModel, model, cost] of [
    ["the result's", MODEL, 'claude-fable-5-2', 3_525],
    ["the helper's, when the result names none", MODEL, undefined, 6_000],
    ["the helper's, when the result names an empty one", MODEL, '', 6_000],
    ["the helper's, a model with another read price", OTHER_MODEL, undefined, 10_950],
  ] as [string, string, string | undefined, number][]) {
    test(`a ping costs at the read price of its result's model, or of its helper's: ${name}`, () => {
      const a = launched([helper('helper-a', 1_000_000, { model: helperModel })])
      const r = settled(a.state, readResult({ isAnswered: false, reason: 'empty-reply', usage: REUSED, model }))
      const line = one(lines(r.logs, 'ping'))
      near(line.cost, cost)
      near(r.state.helpers['helper-a']?.spent, cost)
      expect(line.model).toBe(helperModel)
    })
  }

  test("the give-up point keeps the read price of the helper's model", () => {
    // cost 5000 + 95000 * 0.025 + 5 * 22725 = 121000. the point is 1.2 * 100000 with the helper's
    // model; with the result's it would be 1.225 * 100000, and the ping would launch
    const r = settled(launched().state, { ran: true, usage: usage({ read: 95_000, write: 0, input: 5_000, output: 22_725 }), model: 'claude-fable-5-2' })
    const t = tickAt(r.state, 1_541_000, A)
    expect(t.launches).toEqual([])
    near(one(lines(t.logs, 'stop', 'exhausted')).spent, 121_000)
  })
})

describe('A ping that failed', () => {
  /** the whole line of a failed ping */
  const failedLine = (reason: string) => ({
    v: 1,
    at: 1_272_000,
    event: 'ping',
    session: 'session-1',
    helper: 'helper-a',
    gen: 1_000_000,
    model: 'claude-opus-5-5',
    ttl: '5m',
    ping: 'helper-a@1270000',
    launchAt: 1_270_000,
    requestAt: 1_271_000,
    delayMs: 1_000,
    latenessMs: 0,
    outcome: 'failed',
    reason,
    spent: 0,
    pingAfterMs: 270_000,
  })
  const expectFailed = (r: ReturnType<typeof settled>, reason: string) => {
    expect(r.logs).toEqual([failedLine(reason)])
    expect(r.state.pings).toEqual({})
    const h = r.state.helpers['helper-a']!
    expect([h.base, h.spent, 'prefix' in h]).toEqual([1_000_000, 0, false])
    expect([r.state.backoffMs, r.state.backoffUntil]).toEqual([30_000, 1_302_000])
    expect(r.state.calibration.delays).toEqual([])
  }

  test('an api-error is a failed ping: its reason, the back-off, and no change to the base', () => {
    expectFailed(settled(launched().state, readResult({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: ZEROS })), 'api-error')
  })
  test('an aborted call is a failed ping with reason timeout', () => {
    expectFailed(settled(launched().state, readResult({ isAnswered: false, reason: 'aborted', usage: ZEROS })), 'timeout')
  })
  test('a result of another shape is a failed ping: the back-off, and no change to the base', () => {
    expectFailed(settled(launched().state, { ran: false, reason: 'other' }), 'other')
  })
  test('the usage of a failed ping is not read', () => {
    for (const [reason, code] of [['api-error', 'api-error'], ['aborted', 'timeout']] as const) {
      const a = launched()
      const withCounts = settled(a.state, readResult({ isAnswered: false, reason, usage: REUSED }))
      expectFailed(withCounts, code)
      expect(withCounts).toEqual(settled(a.state, readResult({ isAnswered: false, reason, usage: ZEROS })))
    }
  })
})

describe('A ping that never settles', () => {
  test('a ping that has not settled fails at the first tick at its deadline', () => {
    const before = tickAt(launched().state, 1_329_999, A)
    expect(before.logs).toEqual([])
    expect(Object.keys(before.state.pings)).toEqual([PING])
    const t = tickAt(before.state, 1_330_000, A)
    expect(t.logs[0]).toEqual({
      v: 1,
      at: 1_330_000,
      event: 'ping',
      session: 'session-1',
      helper: 'helper-a',
      gen: 1_000_000,
      model: 'claude-opus-5-5',
      ttl: '5m',
      ping: 'helper-a@1270000',
      launchAt: 1_270_000,
      latenessMs: 0,
      outcome: 'failed',
      reason: 'deadline',
      spent: 0,
      pingAfterMs: 270_000,
    })
    expect(t.logs.slice(1).map(l => [l.event, l.reason])).toEqual([['stop', 'cold']])
    expect(t.state.pings).toEqual({})
    expect([t.state.backoffMs, t.state.backoffUntil]).toEqual([30_000, 1_360_000])
  })

  test('a result at the deadline, before the tick changes nothing', () => {
    const a = launched()
    const before = copy(a.state)
    const r = settled(a.state, { ran: true, usage: REUSED }, 1_271_000, 1_330_000)
    expect(r.state).toEqual(before)
    expect(r.logs).toEqual([])
    const t = tickAt(r.state, 1_330_000, A)
    expect(one(lines(t.logs, 'ping')).reason).toBe('deadline')
    expect(t.state.calibration.delays).toEqual([])
    // a millisecond earlier the same result counts
    expect(one(lines(settled(a.state, { ran: true, usage: REUSED }, 1_271_000, 1_329_999).logs, 'ping')).outcome).toBe('reused')
  })
  test('a result at the deadline, after the tick changes nothing', () => {
    const t = tickAt(launched().state, 1_330_000, A)
    expect(one(lines(t.logs, 'ping')).reason).toBe('deadline')
    const before = copy(t.state)
    const r = settled(t.state, { ran: true, usage: REUSED }, 1_271_000, 1_330_000)
    expect(r.state).toEqual(before)
    expect(r.logs).toEqual([])
  })

  test('an abort before the deadline is a timeout, one at the deadline is left to the deadline', () => {
    const a = launched()
    expect(one(fail(a.state, PING, 1_329_999, 'timeout').logs).reason).toBe('timeout')
    const late = fail(a.state, PING, 1_330_000, 'timeout')
    expect(late.logs).toEqual([])
    expect(Object.keys(late.state.pings)).toEqual([PING])
  })
})

test('reply forms use only valid usage and the result model', () => {
  for (const output of [0, 1, 10]) for (const u of [REUSED, REWRITTEN, UNCACHED, PARTLY_SMALL, ZEROS]) {
    for (const more of [{}, { text: '', content: [], model: '' }, { text: 'different', content: [{ type: 'text', text: 'other' }], model: OTHER_MODEL }]) {
      const counts = { ...u, output_tokens: output }
      const a = readResult({ ...more, isAnswered: true, usage: counts })
      const b = readResult({ ...more, isAnswered: false, reason: 'empty-reply', usage: counts })
      expect(b).toEqual(a)
      expect(a).toMatchObject({ ran: true, usage: counts })
      expect(settled(launched().state, b)).toEqual(settled(launched().state, a))
    }
  }
  for (const field of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) {
    for (const value of [undefined, -1, NaN, Infinity, '0']) {
      const u = { ...REUSED, [field]: value }
      for (const form of [{ isAnswered: true }, { isAnswered: false, reason: 'empty-reply' }])
        expect(readResult({ ...form, usage: u })).toEqual({ ran: false, reason: 'other' })
    }
  }
})

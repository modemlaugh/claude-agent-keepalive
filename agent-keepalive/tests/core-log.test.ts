// docs/design.md, "The log": the fields of each LogRecord by event, the
// pending tool fields, one stop or skip line per helper, generation and
// reason, and one ping line per ping.
import { describe, expect, test } from 'claude-code/testing'
import type { LogRecord } from '../hooks/core'
import {
  DUE,
  LATEST,
  MODEL,
  REUSED,
  SESSION,
  T0,
  config,
  fail,
  fresh,
  helper,
  launchOne,
  lines,
  measure,
  near,
  one,
  tickAt,
  wholePing,
} from './core-fixtures'

const L0 = T0 + DUE
const R0 = L0 + 1_000
const A = [helper('helper-a', T0)]

/** the fields of the design's table */
const FIELDS = new Set([
  'v', 'at', 'event', 'session', 'helper', 'gen', 'model', 'ttl', 'ping', 'launchAt', 'requestAt', 'delayMs',
  'latenessMs', 'read', 'write', 'input', 'output', 'cost', 'prefix', 'spent', 'outcome',
  'superseded', 'reason', 'pendingTool', 'pendingTimeoutMs', 'pendingBackground', 'pingAfterMs', 'fromMs',
])

describe('The log: a ping line', () => {
  test('a measured ping line holds the fields of the table', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    const line = one(lines(m.logs, 'ping'))
    expect(line).toMatchObject({
      v: 1,
      event: 'ping',
      session: SESSION,
      helper: 'helper-a',
      gen: T0,
      model: MODEL,
      ttl: '5m',
      ping: 'helper-a@1270000',
      launchAt: L0,
      requestAt: R0,
      delayMs: 1_000,
      read: 99_000,
      write: 0,
      input: 1_000,
      output: 10,
      prefix: 100_000,
      outcome: 'reused',
      pingAfterMs: 270_000,
    })
    near(line.cost, 6_000)
    expect(line.reason).toBeUndefined()
    expect(line.superseded).toBeUndefined()
  })
  test('a ping line has only fields of the table', () => {
    const r = wholePing(fresh(), L0, A, R0, REUSED)
    for (const line of r.logs) {
      for (const k of Object.keys(line)) expect(FIELDS.has(k)).toBe(true)
    }
  })
  test("latenessMs is the lateness of the tick that launched the ping", () => {
    // ticks 7000 apart: lateness 2000
    const t1 = tickAt(fresh(), L0 - 7_000, A)
    expect(t1.launches).toEqual([])
    const a = launchOne(t1.state, L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    expect(one(lines(m.logs, 'ping')).latenessMs).toBe(2_000)
  })
  test('a failed ping line carries the time, the helper, the reason and the ping id', () => {
    const a = launchOne(fresh(), L0, A)
    const line = one(fail(a.state, a.id, L0 + 200).logs)
    expect(line).toMatchObject({
      v: 1,
      at: L0 + 200,
      event: 'ping',
      session: SESSION,
      helper: 'helper-a',
      gen: T0,
      model: MODEL,
      ttl: '5m',
      ping: 'helper-a@1270000',
      launchAt: L0,
      requestAt: L0,
      delayMs: 0,
      outcome: 'failed',
      reason: 'api-error',
    })
  })
})

describe('The log: stop and skip lines', () => {
  test('a stop line holds the fields of the table', () => {
    const t = tickAt(fresh(), T0 + LATEST + 1, A)
    const line = one(t.logs)
    expect(line).toMatchObject({
      v: 1,
      at: T0 + LATEST + 1,
      event: 'stop',
      session: SESSION,
      helper: 'helper-a',
      gen: T0,
      model: MODEL,
      ttl: '5m',
      reason: 'cold',
      spent: 0,
    })
    for (const k of Object.keys(line)) expect(FIELDS.has(k)).toBe(true)
  })
  test('a skip line holds the fields of the table', () => {
    const cfg = config({ maxInFlight: 1 })
    const t = tickAt(fresh(undefined, cfg), L0, [helper('helper-a', T0), helper('helper-b', T0)], cfg)
    const line = one(t.logs)
    expect(line).toMatchObject({
      v: 1,
      at: L0,
      event: 'skip',
      session: SESSION,
      helper: 'helper-b',
      gen: T0,
      model: MODEL,
      ttl: '5m',
      reason: 'no-slot',
    })
  })
  test("a stop line copies the helper's pending tool call from the agent list", () => {
    const row = helper('helper-a', T0, { pendingTool: { name: 'Bash', timeoutMs: 600_000, background: false } })
    const line = one(tickAt(fresh(), T0 + LATEST + 1, [row]).logs)
    expect(line.pendingTool).toBe('Bash')
    expect(line.pendingTimeoutMs).toBe(600_000)
    expect(line.pendingBackground).toBe(false)
  })
  test("a skip line copies the helper's pending tool call from the agent list", () => {
    const cfg = config({ maxInFlight: 1 })
    const b = helper('helper-b', T0, { pendingTool: { name: 'TaskOutput', background: true } })
    const line = one(tickAt(fresh(undefined, cfg), L0, [helper('helper-a', T0), b], cfg).logs)
    expect(line.pendingTool).toBe('TaskOutput')
    expect(line.pendingTimeoutMs).toBeUndefined()
    expect(line.pendingBackground).toBe(true)
  })
  test('with no tool call in progress, the pending fields are left out', () => {
    const line = one(tickAt(fresh(), T0 + LATEST + 1, A).logs)
    expect(line.pendingTool).toBeUndefined()
    expect(line.pendingTimeoutMs).toBeUndefined()
    expect(line.pendingBackground).toBeUndefined()
  })
  test('one line per helper, generation and reason: two reasons for one helper in one generation each log once', () => {
    const cfg = config({ maxInFlight: 1 })
    // a launches at T0 + 275000; b gets no slot. a's ping fails: a back-off until T0 + 305000.
    const agents = [helper('helper-a', T0), helper('helper-b', T0 + 5_000)]
    const t1 = tickAt(fresh(undefined, cfg), T0 + 275_000, agents, cfg)
    const f = fail(t1.state, one(t1.launches).id, T0 + 275_000, 'api-error', cfg)
    const t2 = tickAt(f.state, T0 + 280_000, agents, cfg)
    const t3 = tickAt(t2.state, T0 + 285_000, agents, cfg)
    const b: LogRecord[] = [...t1.logs, ...t2.logs, ...t3.logs].filter(l => l.helper === 'helper-b')
    expect(lines(b, 'skip', 'no-slot')).toHaveLength(1)
    expect(lines(b, 'skip', 'backoff')).toHaveLength(1)
  })
})

describe('The log: one ping line per ping', () => {
  test('a ping with a result: one line, at its result', () => {
    const a = launchOne(fresh(), L0, A)
    const m = measure(a.state, a.id, R0, REUSED)
    const t = tickAt(m.state, L0 + 10_000, A)
    expect(lines(a.logs, 'ping')).toEqual([])
    expect(lines(m.logs, 'ping')).toHaveLength(1)
    expect(lines(t.logs, 'ping')).toEqual([])
  })
  test('a ping with no result: one line, at its deadline, none at its late result', () => {
    const a = launchOne(fresh(), L0, A)
    const t = tickAt(a.state, L0 + 65_000, A)
    const late = measure(t.state, a.id, L0 + 65_000, REUSED)
    expect(lines(t.logs, 'ping')).toHaveLength(1)
    expect(late.logs).toEqual([])
  })
})

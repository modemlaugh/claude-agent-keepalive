// the end of a helper and the `return` line, as the engine raises the events.
// docs/design.md, "What the pings saved". made-up ids and numbers only.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import type { CoreState } from '../types'
import {
  LONG, OPUS, PLUGIN, SECOND, SESSION, T0,
  acrossReload, answer, at, callsOf, claimByNewCopy, coreState, endSession, logLines, logOf, row, session,
} from './engine-harness'
import type { Options, World } from './engine-harness'

type Counts = [read: number, write: number, input: number]
const BASE: Counts = [100_000, 40_000, 10]
/** BASE and a return that read the 100,000 tokens the ping read, and wrote 400 */
const WHOLE: Counts = [199_500, 40_400, 12]

const counts = ([read, write, input]: Counts) => ({
  input_tokens: input,
  output_tokens: 5,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
})

/** a helper that started after the session did, with these sums in the list */
const helper = (sums: Counts, { at: started = T0, startTime = T0, id = 'helper-a' } = {}): AgentInfo => ({
  ...row(id, { at: started }),
  startTime,
  usage: [{ model: OPUS, ...counts(sums) }],
})

/** the end of a run of `agentId`, the main loop's when there is none */
const complete = ($: Engine, agentId: string | undefined, run?: Counts) =>
  $.turn.complete({
    answer: 'the report',
    durationMs: 1_000,
    isAborted: false,
    turnId: 'turn',
    reason: 'answer',
    ...(agentId === undefined ? {} : { agentId }),
    ...(run === undefined ? {} : { usage: { model: OPUS, ...counts(run) } }),
  } as Parameters<Engine['turn']['complete']>[0])

const returns = (w: World) => logLines(w).filter(one => one.event === 'return')

async function start($: Engine, on: On, options: Options = {}) {
  const heard: Record<string, unknown>[] = []
  on('turn.complete', (_$, e) => {
    heard.push({ ...(e as unknown as Record<string, unknown>) })
    return { text: 'from beneath' }
  })
  const w = await session($, on, { agents: [helper(BASE)], ...options })
  return { w, heard }
}

/** runs until the helper's one ping ran, then its next request began at 330 s */
async function pinged($: Engine, on: On, options: Options = {}) {
  const started = await start($, on, options)
  await at(started.w, 275 * SECOND)
  expect(callsOf(started.w, 'helper-a')).toHaveLength(1)
  return started
}

describe('the event passes on', () => {
  test('of the main loop: unchanged, with no call of the plugin’s', async ($, on) => {
    const { w, heard } = await start($, on)
    const before = w.engineCalls.length
    expect(await complete($, undefined, WHOLE)).toEqual(expect.objectContaining({ text: 'from beneath' }))
    await w.clock.settle()
    expect([heard.length, heard[0]?.answer, w.engineCalls.slice(before)]).toEqual([1, 'the report', []])
  })

  test('of a helper: unchanged', async ($, on) => {
    const { heard } = await start($, on)
    expect(await complete($, 'helper-a', WHOLE)).toEqual(expect.objectContaining({ text: 'from beneath' }))
    expect(heard).toEqual([expect.objectContaining({ agentId: 'helper-a', answer: 'the report', usage: { model: OPUS, ...counts(WHOLE) } })])
  })

  test('it waits for nothing of the plugin’s', async ($, on) => {
    const { w, heard } = await pinged($, on)
    w.onClockNow = () => new Promise(() => {})
    expect(await complete($, 'helper-a', WHOLE)).toEqual(expect.objectContaining({ text: 'from beneath' }))
    expect(heard).toHaveLength(1)
  })

  test('on a Claude Code that is too old, no call is made', async ($, on) => {
    const { w, heard } = await start($, on, { version: { version: '2.1.338' } })
    const before = w.engineCalls.length
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect([heard.length, w.engineCalls.slice(before)]).toEqual([1, []])
  })
})

describe('the `return` line', () => {
  test('of a last request that no tick saw: the run’s counts and the list’s time', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = [helper(BASE, { at: T0 + 331 * SECOND })]
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w)).toEqual([
      {
        v: 1, at: T0 + 330 * SECOND, event: 'return', session: SESSION, helper: 'helper-a', gen: T0, model: OPUS, ttl: '5m',
        nextAt: T0 + 331 * SECOND, pings: 1, spent: 6125, prefix: 100_000, read: 99_500, write: 400, input: 2, kept: 'whole',
      },
    ])
    expect((coreState(w) as CoreState).waits).toEqual({})
  })

  test('of a helper that left the list: the time of the last reading, less the time a request takes to show', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = []
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w).map(one => [one.nextAt, one.kept])).toEqual([[T0 + 320 * SECOND, 'whole']])
  })

  test('of a next request that a tick sees', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = [helper(WHOLE, { at: T0 + 331 * SECOND })]
    await at(w, 335 * SECOND)
    expect(returns(w).map(one => [one.nextAt, one.kept, one.read])).toEqual([[T0 + 331 * SECOND, 'whole', 99_500]])
  })

  test('of the `return` of a helper woken again: `unknown`', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on, { agents: [helper(BASE, { at: T0 - 60 * SECOND })] })
    await at(w, 5 * SECOND)
    await complete($, 'helper-a', BASE)
    w.agents = [helper(BASE, { at: T0 + 6 * SECOND })]
    await at(w, 280 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['unknown'])
  })

  test('of a helper that ended its turn to wait for background work: the next run’s counts', { timeoutMs: LONG }, async ($, on) => {
    const parked = [{ ...helper(BASE), status: 'waiting' as const }]
    const { w } = await start($, on, { agents: parked })
    await at(w, 8 * SECOND)
    await complete($, 'helper-a', BASE)
    await at(w, 280 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    await at(w, 400 * SECOND)
    w.agents = []
    await complete($, 'helper-a', [99_500, 400, 2])
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read, one.write])).toEqual([['whole', 99_500, 400]])
  })

  test('is not written for a helper that had no ping', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 100 * SECOND)
    await complete($, 'helper-a', WHOLE)
    await at(w, 110 * SECOND)
    expect(logLines(w)).toEqual([])
    expect((coreState(w) as CoreState).ended).toEqual({ 'helper-a': T0 + 100 * SECOND })
  })

  test('is not written by a copy that another copy replaced', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    const claimed = claimByNewCopy(w)
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect([returns(w), coreState(w)]).toEqual([[], claimed.value])
  })

  test('after a /clear, the sums that started over are not measured', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await endSession($, w, 'clear', 'session-2')
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(logOf(w, 'session-2').map(one => [one.event, one.kept])).toEqual([['return', 'unknown']])
  })

  acrossReload('a wait with a ping is measured after a reload', { timeoutMs: LONG }, async ($, on, kept) => {
    const { w } = await pinged($, on, { kept })
    return w
  }, async ($, on, kept) => {
    const { w } = await start($, on, { kept })
    w.agents = [helper(WHOLE, { at: T0 + 331 * SECOND })]
    await at(w, 340 * SECOND)
    expect(returns(w).map(one => [one.kept, one.pings])).toEqual([['whole', 1]])
  })

  test('a ping in flight at the end: the line comes when it is settled', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    answer(w, 'helper-a', 'held')
    await at(w, 275 * SECOND)
    await complete($, 'helper-a', BASE)
    await w.clock.settle()
    expect(returns(w)).toEqual([])
    w.held.get('helper-a')?.shift()?.({ value: { isAnswered: true, text: 'ok', usage: counts([99_000, 500, 500]) } })
    await at(w, 285 * SECOND)
    expect(returns(w).map(one => [one.kept, one.pings, one.spent])).toEqual([['none', 1, 6100]])
  })

  test('holds names and numbers only', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    const text = w.files.get(`/data/plugins/${PLUGIN}/logs/${SESSION}.jsonl`) ?? ''
    expect(text).toContain('"event":"return"')
    expect(text).not.toContain('the report')
  })
})

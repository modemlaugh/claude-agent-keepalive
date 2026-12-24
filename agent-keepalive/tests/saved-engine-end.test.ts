// the end of a helper and the `return` line, as the engine raises the events.
// docs/design.md, "What the pings saved". made-up ids and numbers only.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'
import type { AgentInfo, On, SessionEndInput } from 'claude-code'
import type { CoreState } from '../types'
import {
  LONG, OPUS, PLUGIN, SECOND, SESSION, T0,
  acrossReload, answer, at, callsOf, claimByNewCopy, coreState, emptyReply, endSession, logLines, logOf, row, session, startAgain, thrown,
} from './engine-harness'
import type { Options, World } from './engine-harness'

type Counts = [read: number, write: number, input: number]
const BASE: Counts = [100_000, 40_000, 10]
/** BASE and a return that read the 100,000 tokens the ping read, and wrote 400 */
const WHOLE: Counts = [199_500, 40_400, 12]
/** BASE and the waiting request itself */
const ITSELF: Counts = [199_000, 40_300, 12]

const counts = ([read, write, input]: Counts) => ({
  input_tokens: input,
  output_tokens: 5,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
})

/** a helper with these sums in the list. it started before the session did. its waiting request and the answer to it
 * are 99,900 tokens */
const helper = (sums: Counts, { at: started = T0, id = 'helper-a' } = {}): AgentInfo => ({
  ...row(id, { at: started }),
  tokenCount: 99_900,
  usage: [{ model: OPUS, ...counts(sums) }],
})
/** the same as the list has it when a run of the helper ends */
const ended = (sums: Counts, more = {}): AgentInfo => ({ ...helper(sums, more), status: 'completed' })

/** the end of a run of `agentId`, the main loop's when there is none. `run`: the counts of that run */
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

// a woken helper: its first run, the request that waits, a return that lost its cache, and a quick one that read what
// the return wrote. the counts of the woken run less the sums before the return would pass for one whole read
const FIRST: Counts = [8_000, 92_000, 2]
const WAITING: Counts = [108_000, 92_600, 4]
const LOST: Counts = [217_000, 186_100, 8]
const RUN: Counts = [209_000, 94_100, 6]

/** the helper is woken at `from` seconds, with this start time in the list, and gets one ping. what its line says */
async function woken($: Engine, w: World, from: number, startTime: number) {
  const seen = (one: AgentInfo): AgentInfo => ({ ...one, startTime, tokenCount: 101_000 })
  w.agents = [seen(helper(WAITING, { at: T0 + from * SECOND }))]
  // a later one is refused, so the cache is gone at the return
  answer(w, 'helper-a', emptyReply(), thrown())
  await at(w, (from + 590) * SECOND)
  w.agents = [seen(ended(LOST, { at: T0 + (from + 589) * SECOND }))]
  await complete($, 'helper-a', RUN)
  await w.clock.settle()
  return returns(w).map(one => [one.kept, one.pings])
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
  test('of a last request that no tick saw: the list has it at the end', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = [ended(WHOLE, { at: T0 + 331 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w)).toEqual([
      {
        v: 1, at: T0 + 330 * SECOND, event: 'return', session: SESSION, helper: 'helper-a', gen: T0, model: OPUS, ttl: '5m',
        nextAt: T0 + 331 * SECOND, pings: 1, spent: 6125, prefix: 100_000, read: 99_500, write: 400, input: 2, kept: 'whole', keptTokens: 99_500,
      },
    ])
    expect((coreState(w) as CoreState).waits).toEqual({})
  })

  test('of a helper whose row is gone at its end, as in `claude -p`: `unknown`, with the cost of the ping', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on, { agents: [{ ...helper(BASE), startTime: T0 }] })
    await at(w, 330 * SECOND)
    w.agents = []
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.pings, one.spent, one.nextAt])).toEqual([['unknown', 1, 6125, undefined]])
  })

  test('takes nothing from the counts of the run, which the event has', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    // they would pass for a return that read its cache
    w.agents = [ended([109_000, 131_000, 12], { at: T0 + 329 * SECOND })]
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read, one.write])).toEqual([['lost', 9_000, 91_000]])
  })

  test('of a helper whose next run begins at once: the list is read before anything else', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = [ended(WHOLE, { at: T0 + 329 * SECOND })]
    w.onClockNow = () => void (w.agents = [helper([299_500, 40_900, 14], { at: T0 + 330 * SECOND })])
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read, one.nextAt])).toEqual([['whole', 99_500, T0 + 329 * SECOND]])
    expect((coreState(w) as CoreState).ended).toEqual({ 'helper-a': T0 + 329 * SECOND })
  })

  test('of a helper that changed its model before the wait: the former model’s requests do not count', { timeoutMs: LONG }, async ($, on) => {
    const former = { model: 'claude-sonnet-5-6', ...counts([30_000, 50_000, 6]) }
    const changed = (one: AgentInfo): AgentInfo => ({ ...one, usage: [former, ...one.usage!] })
    const { w } = await pinged($, on, { agents: [changed(helper(BASE))] })
    await at(w, 330 * SECOND)
    w.agents = [changed(ended(WHOLE, { at: T0 + 329 * SECOND }))]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read])).toEqual([['whole', 99_500]])
  })

  test('of a next request that a tick sees', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = [helper(WHOLE, { at: T0 + 331 * SECOND })]
    await at(w, 335 * SECOND)
    expect(returns(w).map(one => [one.nextAt, one.kept, one.read])).toEqual([[T0 + 331 * SECOND, 'whole', 99_500]])
  })

  test('of a return that read the cache back and added a large result: `whole`', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await at(w, 330 * SECOND)
    w.agents = [helper([199_500, 55_000, 12], { at: T0 + 331 * SECOND })]
    await at(w, 345 * SECOND)
    expect(returns(w).map(one => [one.kept, one.read, one.write])).toEqual([['whole', 99_500, 15_000]])
  })

  test('of a last answer that took longer than the wait for a ping: no request followed, so `none`', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 400 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    w.agents = [ended(ITSELF)]
    await complete($, 'helper-a')
    w.agents = []
    await at(w, 420 * SECOND)
    expect(returns(w).map(one => [one.kept, one.pings, one.nextAt, one.read])).toEqual([['none', 1, undefined, undefined]])
  })

  test('of a helper that fetched a page: the page’s own request, of another model, does not count', { timeoutMs: LONG }, async ($, on) => {
    // the list has the summary of each page as an entry of its own
    const fetched = (sums: Counts, input: number, started = T0): AgentInfo => ({
      ...helper(sums, { at: started }),
      tokenCount: 25_300,
      usage: [{ model: OPUS, ...counts(sums) }, { model: 'claude-haiku-5-5', ...counts([0, 0, input]) }],
    })
    const { w } = await start($, on, { agents: [fetched([67_391, 25_222, 8], 253)] })
    answer(w, 'helper-a', { value: { isAnswered: true, text: 'ok', usage: counts([25_222, 0, 90]) } })
    await at(w, 330 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    w.agents = [fetched([92_613, 25_423, 10], 30_000, T0 + 329 * SECOND)]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read, one.write, one.input, one.keptTokens])).toEqual([['whole', 25_222, 201, 2, 25_222]])
  })

  // its second run follows at once, or after the row left the list: the sums go on, and the start time is then a new one
  for (const isGone of [false, true]) {
    for (const [kept, sums] of [['whole', WHOLE], ['lost', [109_000, 131_000, 12]]] as const) {
      test(`of a helper woken ${isGone ? 'when its row was gone' : 'at once'}: \`${kept}\``, { timeoutMs: LONG }, async ($, on) => {
        const { w } = await start($, on, { agents: [helper([0, 40_000, 5], { at: T0 - 60 * SECOND })] })
        await at(w, 6 * SECOND)
        w.agents = [ended([0, 40_000, 5], { at: T0 - 60 * SECOND })]
        await complete($, 'helper-a')
        if (isGone) w.agents = []
        await at(w, 16 * SECOND)
        const startTime = isGone ? T0 + 16 * SECOND : T0
        w.agents = [{ ...helper(BASE, { at: T0 + 17 * SECOND }), startTime }]
        await at(w, 330 * SECOND)
        expect(callsOf(w, 'helper-a')).toHaveLength(1)
        w.agents = [{ ...ended([...sums], { at: T0 + 329 * SECOND }), startTime }]
        await complete($, 'helper-a')
        await w.clock.settle()
        expect(returns(w).map(one => [one.kept, one.nextAt])).toEqual([[kept, T0 + 329 * SECOND]])
      })
    }
  }

  test('of a helper that ended its turn to wait for background work: measured at the end of its next run', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 8 * SECOND)
    await complete($, 'helper-a')
    await at(w, 400 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    w.agents = [ended(WHOLE, { at: T0 + 399 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read, one.write])).toEqual([['whole', 99_500, 400]])
  })

  test('of a helper whose size the list does not give yet: its waiting request is not taken for the return', { timeoutMs: LONG }, async ($, on) => {
    // the size is 0 before its first reading
    const { w } = await pinged($, on, { agents: [{ ...helper(BASE), tokenCount: 0 }] })
    w.agents = [helper(ITSELF, { at: T0 + 331 * SECOND })]
    await at(w, 335 * SECOND)
    expect(returns(w).map(one => [one.kept, one.read])).toEqual([['unknown', undefined]])
  })

  test('is not written for a helper that had no ping', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 100 * SECOND)
    await complete($, 'helper-a', WHOLE)
    await at(w, 110 * SECOND)
    expect(logLines(w)).toEqual([])
    expect((coreState(w) as CoreState).ended).toEqual({ 'helper-a': T0 })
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
    w.agents = [ended(WHOLE, { at: T0 + 276 * SECOND })]
    await complete($, 'helper-a')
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

  // the wait holds a flag then, and the new copy must take the state with it
  acrossReload('a wait whose ping read a part of the cache is measured after a reload', { timeoutMs: LONG }, async ($, on, kept) => {
    const { w } = await start($, on, { kept })
    answer(w, 'helper-a', emptyReply({ input_tokens: 49_000, output_tokens: 10, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0 }))
    await at(w, 275 * SECOND)
    expect(Object.values((coreState(w) as CoreState).waits ?? {}).map(one => one.isPart)).toEqual([true])
    return w
  }, async ($, on, kept) => {
    const { w } = await start($, on, { kept })
    w.agents = [helper(WHOLE, { at: T0 + 331 * SECOND })]
    await at(w, 340 * SECOND)
    expect(returns(w).map(one => [one.kept, one.pings])).toEqual([['whole', 1]])
  })

  // the plugin does not hear an end between its two copies: the return lost its cache, and the woken run has two quick
  // requests. the helper is a fork, whose first request reads the cache of its parent, so its own sums are small
  const FORKED: Counts = [99_000, 1_000, 10]
  for (const [name, seconds] of [['before', 334], ['after', 336]] as const) {
    acrossReload(`a run ends between two copies, and the woken one ends ${name} the new copy’s first tick: not \`whole\``, { timeoutMs: LONG }, async ($, on, kept) => {
      const { w } = await start($, on, { kept, agents: [helper(FORKED)] })
      await at(w, 330 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      return w
    }, async ($, on, kept) => {
      kept.agents = [helper(FORKED, { at: T0 + 329 * SECOND })]
      const { w } = await start($, on, { kept })
      await at(w, seconds * SECOND)
      w.agents = [ended([310_600, 93_600, 32], { at: T0 + 333 * SECOND })]
      await complete($, 'helper-a', [202_600, 1_100, 20])
      await at(w, 350 * SECOND)
      expect(returns(w).map(one => one.kept)).toEqual(['unknown'])
    })
  }

  acrossReload('a parked helper’s next run ends after a reload: measured as before it', { timeoutMs: LONG }, async ($, on, kept) => {
    const { w } = await start($, on, { kept })
    await at(w, 8 * SECOND)
    await complete($, 'helper-a')
    await at(w, 280 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    return w
  }, async ($, on, kept) => {
    const { w } = await start($, on, { kept })
    await at(w, 290 * SECOND)
    w.agents = [ended(WHOLE, { at: T0 + 289 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['whole'])
  })

  test('a start that comes again in this copy changes nothing', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await startAgain($)
    await at(w, 330 * SECOND)
    w.agents = [ended(WHOLE, { at: T0 + 329 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['whole'])
  })

  test('a copy that was replaced and starts again goes on with the state that stands', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    claimByNewCopy(w)
    await at(w, 285 * SECOND)
    await startAgain($)
    await at(w, 330 * SECOND)
    w.agents = [ended(WHOLE, { at: T0 + 329 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['whole'])
  })

  test('takes the run’s last request from the list, also when no tick saw it', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 6 * SECOND)
    w.agents = [helper(BASE, { at: T0 + 7 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect((coreState(w) as CoreState).ended).toEqual({ 'helper-a': T0 + 7 * SECOND })
    await at(w, 330 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    // smaller than the waiting request and its answer: a return only because that request is in the sums already
    w.agents = [ended([190_000, 40_400, 12], { at: T0 + 329 * SECOND })]
    await complete($, 'helper-a')
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.keptTokens])).toEqual([['whole', 90_000]])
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

  /** `helper-b` ends, and the session starts again in this copy while the plugin takes that end in */
  async function endAndStart($: Engine, w: World, hasEnd: boolean) {
    await at(w, 100 * SECOND)
    let open = () => {}
    if (hasEnd) {
      const opened = new Promise<void>(resolve => (open = resolve))
      let isFirst = true
      w.onClockNow = () => {
        if (!isFirst) return
        isFirst = false
        return opened
      }
      await complete($, 'helper-b', WHOLE)
      await w.clock.settle()
    }
    // the start's write of the state takes 2 s
    w.stateSetMs = 2 * SECOND
    const started = startAgain($)
    await w.clock.settle()
    open()
    await w.clock.settle()
    await at(w, 104 * SECOND)
    w.stateSetMs = undefined
    await started
    await at(w, 285 * SECOND)
    return [w.stateRefusals.length, callsOf(w, 'helper-a').length, (coreState(w) as CoreState).lastTickAt]
  }
  for (const hasEnd of [false, true]) {
    test(`the session starts again in the same copy, ${hasEnd ? 'while a helper ends' : 'and no helper ends'}: the pings go on`, { timeoutMs: LONG }, async ($, on) => {
      const { w } = await start($, on, { agents: [helper(BASE), helper(BASE, { id: 'helper-b' })] })
      expect(await endAndStart($, w, hasEnd)).toEqual([0, 1, T0 + 282 * SECOND])
    })
  }

  test('holds names and numbers only', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    const text = w.files.get(`/data/plugins/${PLUGIN}/logs/${SESSION}.jsonl`) ?? ''
    expect(text).toContain('"event":"return"')
    expect(text).not.toContain('the report')
  })
})

describe('the session ends', () => {
  const quit = ($: Engine, reason: SessionEndInput['reason']) =>
    $.session.end({ reason, sessionId: SESSION, resume: { id: SESSION } } as Parameters<Engine['session']['end']>[0])

  for (const reason of ['prompt_input_exit', 'logout', 'other', 'unload'] as const) {
    test(`for good (${reason}): a wait that is still on gets its line, with the cost of its pings`, { timeoutMs: LONG }, async ($, on) => {
      const { w } = await pinged($, on)
      const before = w.writes.length
      expect(await quit($, reason)).toEqual({ sessionId: SESSION })
      // written when the hook returns: nothing runs after it
      expect(returns(w).map(one => [one.kept, one.pings, one.spent, one.at])).toEqual([['unknown', 1, 6125, T0 + 275 * SECOND]])
      expect(w.writes.length - before).toBe(1)
    })
  }

  test('with a /clear: no line, and the wait goes on under the new id', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await endSession($, w, 'clear', 'session-2')
    await at(w, 330 * SECOND)
    expect([returns(w), logOf(w, 'session-2')]).toEqual([[], []])
    w.agents = [helper(WHOLE, { at: T0 + 331 * SECOND })]
    await at(w, 340 * SECOND)
    expect(logOf(w, 'session-2').map(one => [one.event, one.kept, one.spent])).toEqual([['return', 'whole', 6125]])
  })

  test('with a /clear whose new id is there at the end: a quit right after writes the line to the new id’s log', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    // the engine answers the new id already when it says that the old session ends
    w.sessionId = 'session-2'
    await quit($, 'clear')
    await quit($, 'other')
    expect([returns(w), logOf(w, 'session-2').map(one => [one.event, one.session, one.kept])]).toEqual([[], [['return', 'session-2', 'unknown']]])
  })

  test('with an in-process resume: no line', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await endSession($, w, 'resume', 'session-2')
    expect([returns(w), logOf(w, 'session-2')]).toEqual([[], []])
  })

  test('with no wait to close: no call of the engine’s', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 100 * SECOND)
    const before = w.engineCalls.length
    await quit($, 'other')
    await w.clock.settle()
    expect(w.engineCalls.slice(before)).toEqual([])
  })

  test('with only a ping in flight: no line, and no call of the engine’s', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    answer(w, 'helper-a', 'held')
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    const before = w.engineCalls.length
    await quit($, 'other')
    await w.clock.settle()
    expect([w.engineCalls.slice(before), returns(w)]).toEqual([[], []])
  })

  // a hook that throws is skipped by the engine, so only the trace tells of it
  const watcher: Plugin = {
    name: 'watcher',
    tier: 'prepend',
    register(on) {
      on('session.end', async ($, e, next) => {
        const result = await next(e)
        $.ui.log(next.trace.map(link => `${link.plugin}: ${link.outcome}`).join(', '))
        return result
      })
    },
  }

  test('on a Claude Code that is too old: no hook fails', { plugins: [watcher] }, async ($, on) => {
    const endings: string[] = []
    on('*', (_$, e, next) => {
      if (next.event !== 'ui.log' || next.origin.plugin !== 'watcher') return next(e)
      endings.push((e as unknown as { text: string }).text)
      return { value: undefined } as never
    })
    await start($, on, { version: { version: '2.1.338' } })
    await quit($, 'other')
    expect(endings).toEqual([expect.stringContaining(`${PLUGIN}: returned`)])
  })

  test('while the session starts again in this copy: the line comes once, and the pings go on', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    // the start's write of the state takes 2 s
    w.stateSetMs = 2 * SECOND
    const started = startAgain($)
    await w.clock.settle()
    const ended = quit($, 'other')
    await w.clock.settle()
    await at(w, 285 * SECOND)
    w.stateSetMs = undefined
    await Promise.all([started, ended])
    expect(returns(w)).toHaveLength(1)
    await at(w, 560 * SECOND)
    expect([w.stateRefusals, callsOf(w, 'helper-a').length]).toEqual([[], 2])
  })

  test('a copy that learns during the end that another one replaced it writes nothing', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    claimByNewCopy(w)
    // the end's read of the clock takes so long that a tick comes, and its write of the state is refused
    let open = () => {}
    const opened = new Promise<void>(resolve => (open = resolve))
    let isFirst = true
    w.onClockNow = () => {
      if (!isFirst) return
      isFirst = false
      return opened
    }
    const ended = quit($, 'other')
    await w.clock.settle()
    await at(w, 280 * SECOND)
    expect(w.stateRefusals).toHaveLength(1)
    open()
    await ended
    expect(returns(w)).toEqual([])
  })

  test('waits for the line and for nothing else: not for the state', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    w.stateSetMs = 60 * SECOND
    await quit($, 'other')
    expect(returns(w)).toHaveLength(1)
  })

  // the line of a wait that has just closed waits for the state, which is saved first
  for (const ms of [undefined, 20, 60 * SECOND]) {
    const state = ms === undefined ? '' : `, whose state takes ${ms} ms to save`
    test(`just after the end of a run${state}: its line is written when the hook returns, and once`, { timeoutMs: LONG }, async ($, on) => {
      const { w } = await pinged($, on)
      w.stateSetMs = ms
      await complete($, 'helper-a', BASE)
      if (ms !== undefined) await w.clock.settle()
      await quit($, 'other')
      expect(returns(w).map(one => [one.pings, one.spent])).toEqual([[1, 6125]])
      await at(w, 340 * SECOND)
      expect(returns(w)).toHaveLength(1)
    })
  }

  test('just after a tick that saw the return: its line is written when the hook returns, and once', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    w.agents = [helper(WHOLE, { at: T0 + 276 * SECOND })]
    w.stateSetMs = 60 * SECOND
    await at(w, 281 * SECOND)
    expect(returns(w)).toEqual([])
    await quit($, 'other')
    expect(returns(w).map(one => [one.kept, one.pings])).toEqual([['whole', 1]])
    await at(w, 345 * SECOND)
    expect(returns(w)).toHaveLength(1)
  })

  test('a copy that another copy replaced writes nothing', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    claimByNewCopy(w)
    await at(w, 280 * SECOND)
    await quit($, 'other')
    expect(returns(w)).toEqual([])
  })

  test('and goes on all the same: the next line has only the later pings', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await quit($, 'other')
    await startAgain($)
    await at(w, 560 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(2)
    w.agents = [helper(WHOLE, { at: T0 + 561 * SECOND })]
    await at(w, 575 * SECOND)
    expect(returns(w).map(one => [one.kept, one.pings, one.spent])).toEqual([['unknown', 1, 6125], ['whole', 1, 6125]])
  })
})

describe('a helper whose first run ended unseen, and that lost its cache when it was woken: never `whole`', () => {
  for (const [name, startTime] of [['the first', 10], ['a new', 40]] as const) {
    acrossReload(`the run ended during a reload, and the list has ${name} start time`, { timeoutMs: LONG }, async ($, on, kept) => {
      const { w } = await start($, on, { kept, agents: [] })
      await at(w, 10 * SECOND)
      w.agents = [{ ...helper(FIRST, { at: T0 + 10 * SECOND }), startTime: T0 + 10 * SECOND }]
      await at(w, 16 * SECOND)
      w.agents = []
      return w
    }, async ($, on, kept) => {
      const { w } = await start($, on, { kept, agents: [] })
      await at(w, 39 * SECOND)
      expect(await woken($, w, 40, T0 + startTime * SECOND)).toEqual([['lost', 1]])
    })
  }

  for (const [name, list] of [['nothing', undefined], ['`null`', null], ['an object', {}], ['one with an empty row', [null]]] as const) {
    test(`the list was ${name}`, { timeoutMs: LONG }, async ($, on) => {
      const { w } = await start($, on, { agents: [] })
      await at(w, 13 * SECOND)
      // the test's engine maps over the agents: this one answers what the case says
      w.agents = { map: () => list } as never
      await complete($, 'helper-a', FIRST)
      await w.clock.settle()
      w.agents = []
      await at(w, 19 * SECOND)
      expect(await woken($, w, 20, T0 + 10 * SECOND)).toEqual([['lost', 1]])
    })
  }
})

describe('a list that cannot be read at the end of a run', () => {
  const broken = (rows: unknown) => ({ map: () => rows }) as never
  const cases: Record<string, (w: World) => void> = {
    'fails': w => void (w.onList = () => { throw new Error('no list in the test') }),
    'is no list': w => void (w.agents = broken({})),
    'has an empty row': w => void (w.agents = broken([null, ended(WHOLE, { at: T0 + 329 * SECOND })])),
    'has a last request that is `null`': w => void (w.agents = broken([{ ...ended(WHOLE), lastRequest: null }])),
  }
  for (const [name, breakList] of Object.entries(cases)) {
    test(`${name}: \`unknown\` with the cost, and the plugin goes on`, { timeoutMs: LONG }, async ($, on) => {
      const { w } = await pinged($, on)
      await at(w, 330 * SECOND)
      breakList(w)
      expect(await complete($, 'helper-a', WHOLE)).toEqual(expect.objectContaining({ text: 'from beneath' }))
      await w.clock.settle()
      expect(returns(w).map(one => [one.kept, one.pings, one.spent])).toEqual([['unknown', 1, 6125]])
      w.onList = undefined
      w.agents = [helper(BASE, { id: 'helper-b', at: T0 + 331 * SECOND })]
      await at(w, 610 * SECOND)
      expect(callsOf(w, 'helper-b')).toHaveLength(1)
    })
  }
})

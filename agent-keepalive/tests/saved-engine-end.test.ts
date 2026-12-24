// the end of a helper and the `return` line, as the engine raises the events.
// docs/design.md, "What the pings saved". made-up ids and numbers only.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'
import type { AgentInfo, On, SessionEndInput } from 'claude-code'
import type { CoreState } from '../types'
import {
  LONG, OPUS, PLUGIN, SECOND, SESSION, T0,
  acrossReload, answer, at, callsOf, claimByNewCopy, coreState, endSession, logLines, logOf, row, session, startAgain,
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

/** a helper that started after the session did, with these sums in the list. its waiting request and the answer to
 * it are 99,900 tokens */
const helper = (sums: Counts, { at: started = T0, startTime = T0, id = 'helper-a' } = {}): AgentInfo => ({
  ...row(id, { at: started }),
  startTime,
  tokenCount: 99_900,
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
        nextAt: T0 + 331 * SECOND, pings: 1, spent: 6125, prefix: 100_000, read: 99_500, write: 400, input: 2, kept: 'whole', keptTokens: 99_500,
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
    await complete($, 'helper-a', ITSELF)
    w.agents = []
    await at(w, 420 * SECOND)
    expect(returns(w).map(one => [one.kept, one.pings, one.nextAt, one.read])).toEqual([['none', 1, undefined, undefined]])
  })

  test('of a helper that fetched a page: the page’s own request, of another model, does not count', { timeoutMs: LONG }, async ($, on) => {
    // the list has the summary of the page as an entry of its own, and the run's counts do not have it
    const fetched: AgentInfo = {
      ...helper([67_391, 25_222, 8]),
      tokenCount: 25_300,
      usage: [{ model: OPUS, ...counts([67_391, 25_222, 8]) }, { model: 'claude-haiku-5-5', ...counts([0, 0, 253]) }],
    }
    const { w } = await start($, on, { agents: [fetched] })
    answer(w, 'helper-a', { value: { isAnswered: true, text: 'ok', usage: counts([25_222, 0, 90]) } })
    await at(w, 330 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    w.agents = []
    await complete($, 'helper-a', [92_613, 25_423, 10])
    await w.clock.settle()
    expect(returns(w).map(one => [one.kept, one.read, one.write, one.input, one.keptTokens])).toEqual([['whole', 25_222, 201, 2, 25_222]])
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

  // the plugin does not hear an end between its two copies. the counts of the run after it are not all that came after
  // the wait: the return lost its cache, and the woken run has two quick requests. the helper is a fork, whose first
  // request reads the cache of its parent, so its own sums are small
  const FORKED: Counts = [99_000, 1_000, 10]
  for (const [name, seconds] of [['before', 9], ['after', 11]] as const) {
    acrossReload(`a run ends between two copies, and the woken one ends ${name} the new copy’s first tick: not \`whole\``, { timeoutMs: LONG }, async ($, on, kept) => {
      const { w } = await start($, on, { kept, agents: [helper(FORKED)] })
      await at(w, 330 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      return w
    }, async ($, on, kept) => {
      kept.agents = [helper(FORKED, { at: T0 + 329 * SECOND })]
      const { w } = await start($, on, { kept })
      await at(w, 333 * SECOND)
      w.agents = []
      await at(w, (325 + seconds) * SECOND)
      await complete($, 'helper-a', [202_600, 1_100, 20])
      await at(w, 350 * SECOND)
      expect(returns(w).map(one => one.kept)).toEqual(['unknown'])
    })
  }

  acrossReload('a parked helper’s next run ends after a reload: another run can lie between, so `unknown`', { timeoutMs: LONG }, async ($, on, kept) => {
    const { w } = await start($, on, { kept, agents: [{ ...helper(BASE), status: 'waiting' }] })
    await at(w, 8 * SECOND)
    await complete($, 'helper-a', BASE)
    await at(w, 280 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    return w
  }, async ($, on, kept) => {
    const { w } = await start($, on, { kept })
    await at(w, 290 * SECOND)
    w.agents = []
    await complete($, 'helper-a', [99_500, 400, 2])
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['unknown'])
  })

  test('a start that comes again in this copy forgets nothing: it heard each end', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    await startAgain($)
    await at(w, 330 * SECOND)
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['whole'])
  })

  test('a copy that was replaced and starts again takes over a state that it did not write', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await pinged($, on)
    claimByNewCopy(w)
    await at(w, 285 * SECOND)
    await startAgain($)
    await at(w, 330 * SECOND)
    await complete($, 'helper-a', WHOLE)
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['unknown'])
  })

  test('takes the run’s last request from the list, also when no tick saw it', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on)
    await at(w, 6 * SECOND)
    w.agents = [{ ...helper(BASE, { at: T0 + 7 * SECOND }), status: 'waiting' }]
    await complete($, 'helper-a', BASE)
    await w.clock.settle()
    expect((coreState(w) as CoreState).ended).toEqual({ 'helper-a': T0 + 7 * SECOND })
    await at(w, 330 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    w.agents = []
    await complete($, 'helper-a', [99_500, 400, 2])
    await w.clock.settle()
    expect(returns(w).map(one => one.kept)).toEqual(['whole'])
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

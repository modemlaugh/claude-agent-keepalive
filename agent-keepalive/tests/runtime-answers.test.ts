// an engine call that fails, or that answers something of another shape
// (docs/design.md, "An unknown runtime"): the cases of its table that no other
// test holds. runtime-missing.test.ts has the calls that are not there.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import type { Calibration, CoreState } from '../types'
import { register } from '../hooks/register'
import { TEXTS } from '../hooks/core/optimize'
import { REMINDER_TEXTS } from '../hooks/core/reminder'
import { METRICS_TEXTS } from '../hooks/core/metrics'
import { SWITCH_TEXTS } from '../hooks/core/session-switch'
import {
  OPUS, PLUGIN, SECOND, T0, ZERO_READ, answer, at, callsOf, coreState, emptyReply, endSession, logLines, row, session,
  startAgain, statusLine,
} from './engine-harness'
import type { Options, World } from './engine-harness'
import { look, optimize } from './optimize-harness'
import { start, stored, type } from './reminder-harness'

// what the engine answers to a call in place of the stand-in: a refusal, or a
// value.
type Instead = { deny: string } | { value: unknown }
const DENY: Instead = { deny: 'refused in the test' }

type Faulty = World & {
  // by the call's name: what it answers from now on.
  instead: Map<string, Instead>
  // how each hook of the plugin ended, as the watcher saw it.
  endings: string[]
  // the calls that were answered from `instead`.
  taken: string[]
}

async function faulty($: Engine, on: On, instead: Record<string, Instead> = {}, options: Options = {}): Promise<Faulty> {
  const answers = new Map(Object.entries(instead))
  const endings: string[] = []
  const taken: string[] = []
  on('*', (_$, e, next) => {
    if (next.event === 'ui.log' && next.origin.plugin === 'watcher') {
      endings.push((e as unknown as { text: string }).text)
      return { value: undefined } as never
    }
    const given = answers.get(next.event)
    if (given === undefined) return next(e)
    taken.push(next.event)
    return given as never
  })
  on('command.run', () => ({ text: 'beneath' }))
  on('turn.complete', () => ({ text: 'beneath' }))
  const w = await session($, on, { agents: [row('helper-a')], ...options })
  return Object.assign(w, { instead: answers, endings, taken })
}

// an inline plugin above the tested one, that says how the plugin's hooks on a
// session's start and end, the status line and a command ended. a hook that
// throws is skipped by the engine, so its outcome is the only sign of it.
const watcher: Plugin = {
  name: 'watcher',
  tier: 'prepend',
  register(on) {
    on('session.start', async ($, e, next) => {
      const result = await next(e)
      $.ui.log(next.trace.map(link => `${link.plugin}: ${link.outcome}`).join(', '))
      return result
    })
    on('session.end', async ($, e, next) => {
      const result = await next(e)
      $.ui.log(next.trace.map(link => `${link.plugin}: ${link.outcome}`).join(', '))
      return result
    })
    on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
      const result = await next(e)
      $.ui.log(next.trace.map(link => `${link.plugin}: ${link.outcome}`).join(', '))
      return result
    })
    on('command.run', async ($, e, next) => {
      const result = await next(e)
      $.ui.log(next.trace.map(link => `${link.plugin}: ${link.outcome}`).join(', '))
      return result
    })
  },
}
const WATCHED = { plugins: [watcher], timeoutMs: 20_000 }
// the plugin's own link comes first in each outcome line.
const failedHooks = (w: Faulty) => w.endings.filter(one => !one.startsWith(`${PLUGIN}: returned`))

const outcomes = (w: World) => logLines(w).filter(one => one.event === 'ping').map(one => one.outcome)

// helper-a's ping reads nothing, so the plugin gives it up until its next
// request. then the session starts again in this copy, which resumes its state
// from $.state, when it can read what stands there.
async function givenUp($: Engine, w: World) {
  answer(w, 'helper-a', emptyReply(ZERO_READ))
  await at(w, 272 * SECOND)
  await startAgain($)
  await at(w, 285 * SECOND)
  return callsOf(w, 'helper-a').map(one => one.at - T0)
}

const command = async ($: Engine, args: string) =>
  ((await $.command.run({ command: PLUGIN, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })) as { text: string }).text

// a stored calibration with what pings showed of an agent type.
const observed = (seen: readonly unknown[]): Calibration =>
  ({ pingAfterMs: 270 * SECOND, delays: [], lateness: [], unshared: [{ project: '/projects/demo', type: 'general-purpose', seen }] }) as unknown as Calibration
const REUSE = { id: 'earlier@1', at: T0 - SECOND, zero: false }

describe('the clock', () => {
  for (const [name, now] of [['text', 'soon'], ['nothing', undefined], ['an object', {}]] as const) {
    test(`a clock that answers ${name} for the time: no ping is sent, and the ticks go on`, WATCHED, async ($, on) => {
      const w = await faulty($, on)
      w.instead.set('clock.now', { value: now })
      await at(w, 100 * SECOND)
      expect(await statusLine($, w, 'base')).toBe('base')
      expect(w.calls).toEqual([])
      w.instead.delete('clock.now')
      await at(w, 275 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      expect(failedHooks(w)).toEqual([])
    })
  }

  test('a clock that fails: the status line passes its text on, and the hook returns', WATCHED, async ($, on) => {
    const w = await faulty($, on)
    w.instead.set('clock.now', DENY)
    expect(await statusLine($, w, 'base')).toBe('base')
    expect(w.endings.length).toBeGreaterThan(0)
    expect(failedHooks(w)).toEqual([])
  })

  // the start alone: from the first tick on the clock answers.
  for (const [name, instead] of [['fails', DENY], ['answers text', { value: 'soon' }]] as const) {
    test(`a clock that ${name} at the start alone, with stored observations: \`off\` and \`on\` work, and the helper is pinged`, WATCHED, async ($, on) => {
      const w = await faulty($, on, { 'clock.now': instead }, { storedCalibration: observed([REUSE]) })
      expect(await command($, 'off')).toBe(SWITCH_TEXTS.OFF)
      expect(await command($, 'on')).toBe(SWITCH_TEXTS.ON)
      w.instead.delete('clock.now')
      await at(w, 275 * SECOND)
      expect(callsOf(w, 'helper-a').map(one => one.at - T0)).toEqual([270 * SECOND])
      expect(failedHooks(w)).toEqual([])
    })
  }

  test('a clock that fails at a second start, with observations in the state alone: the pings go on', WATCHED, async ($, on) => {
    const w = await faulty($, on, {}, { helpersAfterFirstTick: true })
    await at(w, 275 * SECOND)
    expect((coreState(w) as CoreState).calibration.unshared).toHaveLength(1)
    w.store.clear()
    w.instead.set('clock.now', DENY)
    await startAgain($)
    w.instead.delete('clock.now')
    await at(w, 545 * SECOND)
    expect(callsOf(w, 'helper-a').map(one => one.at - T0)).toEqual([270 * SECOND, 540 * SECOND])
    expect(failedHooks(w)).toEqual([])
  })

  test('a clock that fails at the start: a damaged observation is left out at once, and an old one at the first tick', async ($, on) => {
    const old = [1, 2].map(n => ({ id: `old@${n}`, at: T0 - 31 * 86_400_000 + n, zero: true }))
    const w = await faulty($, on, { 'clock.now': DENY }, { storedCalibration: observed([null, { id: 7 }, ...old]) })
    expect((coreState(w) as CoreState).calibration.unshared?.map(one => one.seen)).toEqual([old])
    w.instead.delete('clock.now')
    await at(w, 5 * SECOND)
    expect((coreState(w) as CoreState).calibration.unshared).toEqual([])
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  test('a clock that answers no number: the reminder command says that nothing was saved, and writes nothing', async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    o.w.clockShift = 'soon' as unknown as number
    expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
    expect(stored(o.w)).toBeUndefined()
  })

  test('a clock that answers no number: a look says that it failed, and writes no date of an audit', async ($, on) => {
    const o = await optimize($, on)
    await $.command.run({ command: PLUGIN, args: 'optimize', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    o.w.clockShift = 'soon' as unknown as number
    expect(await look($)).toBe(TEXTS.FAILED)
    expect(stored(o.w)).toBeUndefined()
  })

  test('a timer that the engine refuses: no ping, and the start and the status line return', WATCHED, async ($, on) => {
    const w = await faulty($, on)
    const before = w.timers.length
    w.instead.set('clock.every', DENY)
    await startAgain($)
    await at(w, 400 * SECOND)
    expect(w.timers).toHaveLength(before)
    expect(w.calls).toEqual([])
    expect(await statusLine($, w, 'base')).toBe('base')
    expect(failedHooks(w)).toEqual([])
  })
})

describe("the session's state", () => {
  test('a state that cannot be read: no ping, and the hooks return', WATCHED, async ($, on) => {
    const w = await faulty($, on, { 'state.get': DENY })
    await at(w, 400 * SECOND)
    expect(w.calls).toEqual([])
    expect(await statusLine($, w, 'base')).toBe('base')
    await endSession($, w, 'clear', 'session-2')
    expect(failedHooks(w)).toEqual([])
  })

  for (const [name, value] of [['no version', { value: undefined }], ['a number', 7]] as const) {
    test(`a state that is answered with ${name}: no ping`, async ($, on) => {
      const w = await faulty($, on, { 'state.get': { value } })
      await at(w, 400 * SECOND)
      expect(w.calls).toEqual([])
    })
  }

  test('a write that is answered in another shape counts as landed: the pings keep their limits', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await faulty($, on)
    w.instead.set('state.set', { value: 7 })
    answer(w, 'helper-a', emptyReply(ZERO_READ))
    await at(w, 600 * SECOND)
    expect(w.calls).toHaveLength(1)
  })
})

describe('a state that loses its version after the start', () => {
  test('no write without a condition, and no ping, until the state has a version again', async ($, on) => {
    const w = await faulty($, on)
    // the host clears the state: the plugin's next write is refused.
    const lose = (version: number) => {
      w.state.set(`${PLUGIN}/core/`, { value: undefined, version })
      w.instead.set('state.get', { value: { value: undefined } })
    }
    lose(100)
    await at(w, 100 * SECOND)
    expect(w.stateRefusals.length).toBeGreaterThan(0)
    expect(coreState(w)).toBeUndefined()
    w.instead.delete('state.get')
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    lose(1_000)
    await at(w, 545 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    expect(coreState(w)).toBeUndefined()
  })
})

describe('the session id', () => {
  test('one that cannot be read at the start: no ping, and the hooks return', WATCHED, async ($, on) => {
    const w = await faulty($, on, { 'session.id': DENY })
    await at(w, 400 * SECOND)
    await endSession($, w, 'clear', 'session-2')
    expect(w.calls).toEqual([])
    expect(failedHooks(w)).toEqual([])
  })

  for (const [name, id] of [['a number', 7], ['an object', { id: 'session-1' }], ['empty text', '']] as const) {
    test(`one that is ${name} at the start: no ping, since no state of it could be resumed`, async ($, on) => {
      const w = await faulty($, on, { 'session.id': { value: id } })
      await at(w, 400 * SECOND)
      expect(w.calls).toEqual([])
      expect(w.state.size).toBe(0)
    })
  }

  test('one of another shape at a tick is not taken: the state keeps its id, and the pings go on', async ($, on) => {
    const w = await faulty($, on)
    w.instead.set('session.id', { value: '' })
    await at(w, 100 * SECOND)
    w.instead.set('session.id', { value: 7 })
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    expect((coreState(w) as CoreState).session).toBe('session-1')
  })
})

describe('the list of helpers', () => {
  for (const [name, instead] of [['cannot be read', DENY], ['is no list', { value: { agents: [] } }]] as const) {
    test(`a list that ${name}: no ping, and the next good one is read`, async ($, on) => {
      const w = await faulty($, on)
      w.instead.set('agent.list', instead)
      await at(w, 280 * SECOND)
      expect(w.calls).toEqual([])
      w.instead.delete('agent.list')
      await at(w, 285 * SECOND)
      expect(callsOf(w, 'helper-a').map(one => one.at - T0)).toEqual([285 * SECOND])
    })
  }

  test('a row that is no agent: no ping while the list holds it, and the hooks return', WATCHED, async ($, on) => {
    const w = await faulty($, on)
    w.instead.set('agent.list', { value: [row('helper-a'), null] })
    await at(w, 400 * SECOND)
    expect(w.calls).toEqual([])
    expect(await statusLine($, w, 'base')).toBe('base')
    expect(failedHooks(w)).toEqual([])
  })

  for (const [name, lastRequest] of [['null', null], ['a number', 7], ['text', 'soon'], ['a list', []]] as const) {
    test(`a last request that is ${name} counts as absent: the other helper is pinged`, async ($, on) => {
      const other = { ...row('helper-b'), lastRequest } as unknown as AgentInfo
      const w = await faulty($, on, {}, { agents: [row('helper-a'), other] })
      await at(w, 275 * SECOND)
      expect(w.calls.map(one => one.helperId)).toEqual(['helper-a'])
    })
  }

  const odd = row('helper-b')
  for (const [name, other] of [
    ['a cache lifetime of another kind', { ...odd, lastRequest: { ...odd.lastRequest, cacheTtl: '10m' } }],
    ['an agent type that is no text', { ...odd, type: { name: 'x' } }],
    ["a last request's model that is no text", { ...odd, lastRequest: { ...odd.lastRequest, model: 7 } }],
  ] as const) {
    test(`a row with ${name} costs no other helper its give-up mark at a new start`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await faulty($, on, {}, { agents: [row('helper-a'), other as unknown as AgentInfo] })
      expect(await givenUp($, w)).toEqual([270 * SECOND])
    })
  }
})

describe('the project root', () => {
  test('one that is no text is a failed read: the core keeps no project from it, and a give-up mark is resumed', { timeoutMs: 20_000 }, async ($, on) => {
    const w = await faulty($, on, { 'session.root': { value: { path: '/projects/demo' } } })
    expect(await givenUp($, w)).toEqual([270 * SECOND])
    expect((coreState(w) as CoreState).project).toBeUndefined()
  })
})

describe('the folder for the log', () => {
  for (const [name, instead] of [
    ['cannot be read', DENY],
    ['is answered with nothing', { value: null }],
    ['is no text', { value: { CLAUDE_PLUGIN_DATA: 7 } }],
  ] as const) {
    test(`an environment that ${name} at the start: the helper is pinged, and nothing is written to disk`, WATCHED, async ($, on) => {
      const w = await faulty($, on, { 'process.hookEnv': instead })
      await at(w, 275 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      expect(await statusLine($, w, 'base')).toBe('base ♨️1')
      expect(w.writes).toEqual([])
      expect(failedHooks(w)).toEqual([])
    })
  }

  test('with no folder, nothing is written to disk after a /clear either', async ($, on) => {
    const w = await faulty($, on, { 'process.hookEnv': DENY })
    await endSession($, w, 'clear', 'session-2')
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    expect(w.writes).toEqual([])
  })
})

describe("the plugin's store", () => {
  for (const [name, instead] of [
    ['a store that fails', { 'store.get': DENY, 'store.set': DENY }],
    ['a store that answers in another shape', { 'store.get': { value: 7 }, 'store.set': { value: 7 } }],
  ] as const) {
    test(`${name}: the helper is pinged at the default time, and logged`, async ($, on) => {
      const w = await faulty($, on, instead)
      await at(w, 275 * SECOND)
      expect(callsOf(w, 'helper-a').map(one => one.at - T0)).toEqual([270 * SECOND])
      expect(outcomes(w)).toEqual(['reused'])
    })
  }
})

describe('the files', () => {
  test('a removal that fails: the old log stays, and the helper is pinged', async ($, on) => {
    const old = [{ name: 'old.jsonl', kind: 'file', size: 4, mtimeMs: -40 * 86_400_000, isLink: false }]
    const w = await faulty($, on, { 'fs.list': { value: old }, 'fs.remove': DENY })
    await at(w, 275 * SECOND)
    expect(w.taken).toContain('fs.remove')
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  test('a listing that is no list: no log is removed, and the helper is pinged', async ($, on) => {
    const w = await faulty($, on, { 'fs.list': { value: 7 } })
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  test('a log that is read as no text: its lines are lost, and the helper is pinged', async ($, on) => {
    const w = await faulty($, on, { 'fs.read': { value: { text: 'x' } } })
    await at(w, 545 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(2)
    expect(w.writes).toEqual([])
    expect(w.toasts).toEqual([])
  })
})

// -- what the pings saved --

// the counts of a helper's requests: before its return, and with a return in
// them that read the whole cache back.
const counts = (read: unknown, write: number, input: number) =>
  ({ model: OPUS, input_tokens: input, output_tokens: 5, cache_read_input_tokens: read, cache_creation_input_tokens: write })
const BEFORE = counts(100_000, 40_000, 10)
const RETURNED = counts(199_500, 40_400, 12)
// a helper with the numbers that the list gives of it, and `more` in place of
// some of them. then the same after its return.
const counted = (more: Record<string, unknown> = {}) =>
  ({ ...row('helper-a'), tokenCount: 99_900, usage: [BEFORE], ...more }) as unknown as AgentInfo
const returned = (more: Record<string, unknown> = {}) =>
  counted({ usage: [RETURNED], ...more, lastRequest: { ...row('helper-a').lastRequest, ...(more.lastRequest as object | undefined), at: T0 + 276 * SECOND } })
const runEnds = async ($: Engine, w: World, more: Record<string, unknown> = {}) => {
  const result = await $.turn.complete({
    answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', agentId: 'helper-a', ...more,
  } as unknown as Parameters<Engine['turn']['complete']>[0])
  await w.clock.settle()
  return result
}
const kept = (w: World) => logLines(w).filter(one => one.event === 'return').map(one => one.kept)
// helper-a waits, and had its ping.
async function waiting($: Engine, on: On, more: Record<string, unknown> = {}) {
  const w = await faulty($, on, {}, { agents: [counted(more)] })
  await at(w, 275 * SECOND)
  expect(callsOf(w, 'helper-a')).toHaveLength(1)
  return w
}

describe('`metrics`', () => {
  for (const [name, call, instead] of [
    ['a clock that fails', 'clock.now', DENY],
    ['a clock that answers text', 'clock.now', { value: 'soon' }],
    ['a look for the folder that fails', 'fs.exists', DENY],
    ['a look for the folder that answers a number', 'fs.exists', { value: 7 }],
    ['a look for the folder that answers nothing', 'fs.exists', { value: undefined }],
    ['a listing that fails', 'fs.list', DENY],
    ['a listing that is no list', 'fs.list', { value: 7 }],
    ['a listing with a row that is no file', 'fs.list', { value: [null] }],
  ] as const) {
    test(`${name}: \`metrics\` says that it could not read, and the pings go on`, WATCHED, async ($, on) => {
      const w = await waiting($, on)
      w.instead.set(call, instead)
      expect(await command($, 'metrics')).toBe(METRICS_TEXTS.NOT_READ)
      w.instead.delete(call)
      await at(w, 545 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(2)
      expect(failedHooks(w)).toEqual([])
    })
  }

  for (const [name, instead] of [['cannot be read', DENY], ['is no text', { value: { text: 'x' } }]] as const) {
    test(`a log that ${name}: \`metrics\` says so of each part`, WATCHED, async ($, on) => {
      const w = await waiting($, on)
      w.instead.set('fs.read', instead)
      const text = await command($, 'metrics')
      expect(text.split('The log could not be read, so what the pings saved is not known.')).toHaveLength(3)
      expect(failedHooks(w)).toEqual([])
    })
  }
})

describe('the end of a helper', () => {
  for (const [name, instead] of [['cannot be read', DENY], ['is no list', { value: 7 }], ['has a row that is no agent', { value: [null] }]] as const) {
    test(`a list that ${name} at the end of a helper: its wait is not measured`, async ($, on) => {
      const w = await waiting($, on)
      w.agents = [returned()]
      w.instead.set('agent.list', instead)
      expect(await runEnds($, w)).toEqual(expect.objectContaining({ text: 'beneath' }))
      expect(kept(w)).toEqual(['unknown'])
    })
  }

  for (const [name, instead] of [['fails', DENY], ['answers text', { value: 'soon' }]] as const) {
    test(`a clock that ${name} at the end of a helper: the next ticks measure its wait, and no helper loses its give-up mark`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await faulty($, on, {}, { agents: [counted(), { ...row('helper-b') }] })
      answer(w, 'helper-b', emptyReply(ZERO_READ))
      await at(w, 275 * SECOND)
      w.instead.set('clock.now', instead)
      expect(await runEnds($, w)).toEqual(expect.objectContaining({ text: 'beneath' }))
      w.instead.delete('clock.now')
      expect(kept(w)).toEqual([])
      await startAgain($)
      w.agents = [returned(), row('helper-b')]
      await at(w, 285 * SECOND)
      expect(callsOf(w, 'helper-b')).toHaveLength(1)
      expect(kept(w)).toEqual(['whole'])
    })
  }

  // the end of a run that the core is not told of. in the next run the return
  // finds the cache lost, and a quick request reads what it wrote.
  const sum = (...all: number[][]) => {
    const [read, write, input] = [0, 1, 2].map(i => all.reduce((n, one) => n + one[i]!, 0)) as [number, number, number]
    return counts(read, write, input)
  }
  const FIRST = [70_000, 34_000, 10]
  const AGAIN = [70_000, 29_900, 10]
  const LOST = [8_000, 92_500, 10]
  const QUICK = [100_500, 500, 10]
  for (const [name, instead, more] of [
    ['when the clock fails', DENY, {}],
    ['that names its helper by a number', undefined, { agentId: 7 }],
  ] as const) {
    const firstEnds = async ($: Engine, w: Awaited<ReturnType<typeof faulty>>, seconds = 12) => {
      await at(w, seconds * SECOND)
      if (instead !== undefined) w.instead.set('clock.now', instead)
      expect(await runEnds($, w, more)).toEqual(expect.objectContaining({ text: 'beneath' }))
      w.instead.delete('clock.now')
    }
    const helper = (seconds: number, ...requests: number[][]) =>
      counted({ lastRequest: { ...row('helper-a').lastRequest, at: T0 + seconds * SECOND }, tokenCount: 105_000, usage: [sum(...requests)] })

    test(`an end ${name}: a wait that goes on in the list is not \`whole\` when its cache was lost`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await faulty($, on, {}, { agents: [helper(0, FIRST)] })
      await firstEnds($, w)
      await at(w, 300 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      // it leaves out what the run before thought: smaller than the size in the list
      w.agents = [helper(301, FIRST, LOST)]
      await at(w, 306 * SECOND)
      w.agents = [helper(307, FIRST, LOST, QUICK)]
      await at(w, 330 * SECOND)
      expect(kept(w)).toEqual(['unknown'])
    })

    for (const [when, seconds] of [['', 12], [', before the first tick', 3]] as const) test(`an end ${name}${when}: a wait of the helper's next run is not \`whole\` when its cache was lost`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await faulty($, on, {}, { agents: [helper(0, FIRST)] })
      await firstEnds($, w, seconds)
      w.agents = []
      await at(w, 22 * SECOND)
      w.agents = [helper(23, FIRST, AGAIN)]
      await at(w, 300 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      w.agents = [helper(307, FIRST, AGAIN, LOST, QUICK)]
      await runEnds($, w)
      expect(kept(w)).toEqual(['lost'])
    })
  }

  // which request was the last one of that run is not known then.
  for (const [name, instead] of [['cannot be read', DENY], ['is no list', { value: 7 }], ['has the helper no more', { value: [] }]] as const) {
    test(`a list that ${name} at the end of a run that no tick saw: a wait of the next run is not \`whole\` when its cache was lost`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await faulty($, on, {}, { agents: [] })
      await at(w, 12 * SECOND)
      w.instead.set('agent.list', instead)
      expect(await runEnds($, w)).toEqual(expect.objectContaining({ text: 'beneath' }))
      w.instead.delete('agent.list')
      await at(w, 22 * SECOND)
      const helper = (seconds: number, ...requests: number[][]) =>
        counted({ lastRequest: { ...row('helper-a').lastRequest, at: T0 + seconds * SECOND }, tokenCount: 105_000, usage: [sum(...requests)] })
      w.agents = [helper(23, FIRST, AGAIN)]
      await at(w, 300 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(1)
      w.agents = [helper(307, FIRST, AGAIN, LOST, QUICK)]
      await runEnds($, w)
      expect(kept(w)).toEqual(['lost'])
    })
  }

  for (const [name, usage] of [['nothing', undefined], ['a number', 7], ['null', null], ['text', counts('many', 1, 1)]] as const) {
    test(`a run whose counts are ${name}: its wait is measured by the list`, async ($, on) => {
      const w = await waiting($, on)
      w.agents = [returned()]
      expect(await runEnds($, w, { usage })).toEqual(expect.objectContaining({ text: 'beneath' }))
      expect(kept(w)).toEqual(['whole'])
    })
  }

  for (const [name, agentId] of [['a number', 7], ['null', null], ['an object', { id: 'helper-a' }]] as const) {
    test(`an agent id that is ${name}: the event passes on, and the state stays as it is`, async ($, on) => {
      const w = await waiting($, on)
      const before = coreState(w)
      expect(await runEnds($, w, { agentId })).toEqual(expect.objectContaining({ text: 'beneath' }))
      expect(coreState(w)).toEqual(before)
      expect(kept(w)).toEqual([])
    })
  }

  for (const [name, more] of [
    ['a size that is text', { tokenCount: '99900' }],
    ['a size with no end', { tokenCount: Infinity }],
    ['sums that are no list', { usage: 7 }],
    ['sums with a row that is nothing', { usage: [BEFORE, null] }],
    ['sums with a count that is text', { usage: [counts('many', 40_000, 10)] }],
    ["a last request's model that is no text", { lastRequest: { ...row('helper-a').lastRequest, model: 7 } }],
  ] as const) {
    test(`a row with ${name}: its wait is \`unknown\`, and a new start resumes the state`, { timeoutMs: 20_000 }, async ($, on) => {
      const w = await waiting($, on, more)
      const { waits } = coreState(w) as CoreState
      await startAgain($)
      expect((coreState(w) as CoreState).waits).toEqual(waits)
      w.agents = [returned(more)]
      await runEnds($, w)
      expect(kept(w)).toEqual(['unknown'])
    })
  }
})

describe("the session's end", () => {
  for (const [name, instead] of [['fails', DENY], ['answers text', { value: 'soon' }]] as const) {
    test(`a clock that ${name} at the session's end: the hook returns, and only the line of a wait that is still on is lost`, WATCHED, async ($, on) => {
      const w = await waiting($, on)
      w.instead.set('clock.now', instead)
      await endSession($, w, 'other', 'session-1')
      w.instead.delete('clock.now')
      expect(failedHooks(w)).toEqual([])
      expect(kept(w)).toEqual([])
      expect(outcomes(w)).toEqual(['reused'])
      // the session goes on all the same: the wait still gets its line.
      w.agents = [returned()]
      await runEnds($, w)
      expect(kept(w)).toEqual(['whole'])
    })
  }
})

describe('a call whose answer the plugin does not read', () => {
  const unread = ['fs.write', 'fs.remove', 'ui.toast', 'ui.invalidate', 'tool.register', 'clock.sleep']
  test('any value in its place changes nothing: the helper is pinged and warm, and the command goes on', WATCHED, async ($, on) => {
    const w = await faulty($, on, Object.fromEntries(unread.map(name => [name, { value: 7 }])))
    const ran = await $.command.run({ command: PLUGIN, args: 'optimize', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    expect((ran as { text: string }).text).toBe('beneath')
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    expect(w.toasts).toEqual([])
    expect(failedHooks(w)).toEqual([])
  })
})

describe('the pop-up', () => {
  // the kit answers a pop-up with nothing, so this start runs on a `$` of its own.
  test('one that rejects on a version that is too old: the start returns, and nothing is left unhandled', async () => {
    const hooks = new Map<string, (...args: unknown[]) => Promise<unknown>>()
    register(((event: string, ...rest: unknown[]) => {
      hooks.set(event, rest.at(-1) as (...args: unknown[]) => Promise<unknown>)
      return { catch: () => undefined }
    }) as never, {} as never)
    let toasts = 0
    const toast = async () => {
      toasts++
      throw new Error('refused in the test')
    }
    const $old = { session: { version: async () => ({ version: '2.0.0' }) }, ui: { toast } }
    expect(await hooks.get('session.start')!($old, { isInteractive: true }, async () => 'beneath')).toBe('beneath')
    expect(toasts).toBe(1)
  })
})

describe('the audit', () => {
  const run = async ($: Engine) =>
    $.command.run({ command: PLUGIN, args: 'optimize', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  test('an environment variable that is no text: only the audit says that it failed', async ($, on) => {
    const o = await optimize($, on, { agents: [row('helper-a')] })
    o.env = { HOME: 7 as unknown as string }
    await run($)
    expect(await look($)).toBe(TEXTS.FAILED)
  })

  test("the hooks' environment with a folder that is no text: the report comes, and no file is written", async ($, on) => {
    const o = await optimize($, on, { hookEnv: { CLAUDE_PLUGIN_DATA: 7 } as never })
    await run($)
    await look($)
    await $.prompt.submit({ text: 'yes', wait: false, origin: { kind: 'composer' } })
    const report = (await $.tool.call({ tool: 'mcp__agent-keepalive__optimize', action: 'analyze' } as never)) as { result: string }
    expect(report.result).toContain('It could not be written.')
    expect(o.w.writes.map(one => one.path)).toEqual([])
  })
})

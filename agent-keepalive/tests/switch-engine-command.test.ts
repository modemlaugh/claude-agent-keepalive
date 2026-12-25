// `/agent-keepalive off` and `on`, as the engine raises them: the answers, what
// they pass on, the failed writes and the mark. docs/design.md, "The switch for
// a session".
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { SWITCH_TEXTS } from '../hooks/core/session-switch'
import type { CoreState } from '../types'
import {
  LOG, LONG, PLUGIN, SECOND,
  answer, at, callsOf, claimByNewCopy, coreState, emptyReply, logLines, release, row, session, statusLine,
} from './engine-harness'
import type { Options, World } from './engine-harness'

const NAMES = [PLUGIN, `${PLUGIN}:${PLUGIN}`]
/** what the engine beneath answers to a command that the plugin passes on */
const BENEATH = 'the command ran'

const type = ($: Engine, args: string, name = PLUGIN) =>
  $.command.run({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
const shown = (text: string) => ({ text, isTextDisplayOnly: true })

async function start($: Engine, on: On, options: Options = {}) {
  const passed: string[] = []
  on('command.run', (_$, e) => {
    passed.push(e.args)
    return { text: BENEATH } as never
  })
  const w = await session($, on, options)
  return { w, passed }
}

const state = (w: World) => coreState(w) as CoreState

describe('the answers', () => {
  for (const name of NAMES) {
    test(`off, off, on, on under the name ${name}: for the person alone, with no model call`, async ($, on) => {
      const { w, passed } = await start($, on, { agents: [row('helper-a')] })
      expect(await type($, 'off', name)).toEqual(shown(SWITCH_TEXTS.OFF))
      expect(state(w).pingsOff).toBe(true)
      expect(await type($, ' off ', name)).toEqual(shown(SWITCH_TEXTS.ALREADY_OFF))
      expect(await type($, 'on', name)).toEqual(shown(SWITCH_TEXTS.ON))
      expect(state(w).pingsOff).toBeUndefined()
      expect(await type($, 'on', name)).toEqual(shown(SWITCH_TEXTS.ALREADY_ON))
      expect([passed, w.calls]).toEqual([[], []])
    })
  }

  test('`on` when the pings are on writes nothing, also when a change of the state is not saved yet', async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a')] })
    w.isStateBroken = true
    await at(w, 270 * SECOND)
    const writes = () => w.engineCalls.filter(one => one === 'state.set' || one === 'store.set').length
    const before = writes()
    expect(before).toBeGreaterThan(0)
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.ALREADY_ON))
    expect(writes()).toBe(before)
  })

  test('a word after `off` or `on` gets the two forms, with no read and no write', async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    const before = w.engineCalls.length
    expect(await type($, 'off now')).toEqual(shown(SWITCH_TEXTS.FORMS))
    expect(await type($, 'on 1')).toEqual(shown(SWITCH_TEXTS.FORMS))
    expect([w.engineCalls.slice(before), passed, state(w).pingsOff]).toEqual([[], [], undefined])
  })

  test('other words are passed on', async ($, on) => {
    const { passed } = await start($, on)
    for (const words of ['OFF', 'status', '']) expect(await type($, words)).toEqual({ text: BENEATH })
    expect(passed).toEqual(['OFF', 'status', ''])
  })

  test('on a Claude Code that is too old the command is passed on, and nothing is read or written', async ($, on) => {
    const { w, passed } = await start($, on, { version: { version: '2.1.338' } })
    const before = w.engineCalls.length
    expect(await type($, 'off')).toEqual({ text: BENEATH })
    expect(await type($, 'on')).toEqual({ text: BENEATH })
    expect([passed, w.engineCalls.slice(before), w.stateSets]).toEqual([['off', 'on'], [], []])
  })

  test('a session whose start left no state says that the plugin is not ready', async ($, on) => {
    // with no session id the plugin sits the session out (docs/design.md, "An unknown runtime")
    const { w, passed } = await start($, on, { sessionId: '' })
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.NOT_READY))
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.NOT_READY))
    expect([passed, w.stateSets]).toEqual([[], []])
  })
})

describe('a copy that another copy replaced', () => {
  test('one that knows it passes the command on', async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    claimByNewCopy(w)
    await at(w, 10 * SECOND)
    expect(await type($, 'off')).toEqual({ text: BENEATH })
    expect(passed).toEqual(['off'])
  })

  test('one that learns it at the write of `off` claims nothing and passes the command on', async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    const claimed = claimByNewCopy(w)
    expect(await type($, 'off')).toEqual({ text: BENEATH })
    await at(w, 280 * SECOND)
    expect([passed, w.calls, coreState(w)]).toEqual([['off'], [], claimed.value])
  })

  test('one that learns it at the write of `on` claims nothing and passes the command on', async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    await type($, 'off')
    const claimed = claimByNewCopy(w)
    expect(await type($, 'on')).toEqual({ text: BENEATH })
    await at(w, 280 * SECOND)
    expect([passed, w.calls, coreState(w)]).toEqual([['on'], [], claimed.value])
  })
})

describe('a write that fails', () => {
  test('of `off`: the pings are off at once, the answer says it is not saved, and a later save writes it', async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a')] })
    w.isStateBroken = true
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF_NOT_SAVED))
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF_NOT_SAVED))
    w.isStateBroken = false
    await at(w, 280 * SECOND)
    expect([w.calls, state(w).pingsOff]).toEqual([[], true])
  })

  test('of `off`: `off` again writes it, also though it is off already', async ($, on) => {
    const { w } = await start($, on)
    w.isStateBroken = true
    await type($, 'off')
    w.isStateBroken = false
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.ALREADY_OFF))
    expect(state(w).pingsOff).toBe(true)
  })

  test('of `on`: the pings stay off, and the next `on` that is saved turns them on', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a')] })
    await type($, 'off')
    w.isStateBroken = true
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.ON_NOT_SAVED))
    w.isStateBroken = false
    await at(w, 275 * SECOND)
    expect([w.calls, state(w).pingsOff]).toEqual([[], true])
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.ON))
    await at(w, 280 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })
})

describe('the host cleared the state', () => {
  test('`on` is saved on the version that stands', async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a')] })
    await type($, 'off')
    for (const key of [...w.state.keys()]) w.state.set(key, { value: undefined, version: 50 })
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.ON))
    expect(state(w).pingsOff).toBeUndefined()
  })

  test('`off` holds when it is saved again under the same id', async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a')] })
    await type($, 'off')
    for (const key of [...w.state.keys()]) w.state.set(key, { value: undefined, version: 50 })
    await at(w, 280 * SECOND)
    expect([state(w).pingsOff, w.calls]).toEqual([true, []])
  })
})

describe('the mark', () => {
  test('goes at `off` with one new drawing, and comes back at `on` while the cache is still warm', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    await at(w, 285 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    const before = w.redraws.length
    await type($, 'off')
    expect([w.redraws.length - before, await statusLine($, w, 'base')]).toEqual([1, 'base'])
    await at(w, 300 * SECOND)
    expect([w.redraws.length - before, await statusLine($, w, 'base')]).toEqual([1, 'base'])
    await type($, 'on')
    expect([w.redraws.length - before, await statusLine($, w, 'base')]).toEqual([2, 'base ♨️1'])
  })

  test('a ping that was sent is logged with its cost while off, and shows no mark', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    const before = w.redraws.length
    await release(w, 'helper-a', emptyReply())
    expect(logLines(w).map(one => [one.event, one.outcome, one.cost])).toEqual([['ping', 'reused', 6125]])
    expect([state(w).helpers['helper-a']?.spent, state(w).helpers['helper-a']?.warm, state(w).pings]).toEqual([6125, true, {}])
    expect([w.redraws.length - before, await statusLine($, w, 'base')]).toEqual([0, 'base'])
    await at(w, 600 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  test('off keeps the books of the helpers, and writes no log line for them', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a'), row('helper-b')] })
    await type($, 'off')
    await at(w, 10 * SECOND)
    w.agents = [row('helper-a', { at: 1_008_000 })]
    await at(w, 600 * SECOND)
    expect([Object.keys(state(w).helpers), state(w).helpers['helper-a']?.gen]).toEqual([['helper-a'], 1_008_000])
    expect([w.calls, w.files.has(LOG)]).toEqual([[], false])
  })
})

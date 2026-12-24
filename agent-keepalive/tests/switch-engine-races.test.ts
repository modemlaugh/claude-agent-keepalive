// `/agent-keepalive off` against a tick and a ping under way: a ping whose call
// has begun runs to its end, and one whose call has not begun does not begin.
// docs/design.md, "The switch for a session".
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { SWITCH_TEXTS } from '../hooks/core/session-switch'
import type { CoreState } from '../types'
import {
  LOG, LONG, PLUGIN, SECOND,
  answer, at, callsOf, coreState, logLines, release, row, session, thrown,
} from './engine-harness'
import type { World } from './engine-harness'

const type = ($: Engine, args: string) =>
  $.command.run({ command: PLUGIN, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
const shown = (text: string) => ({ text, isTextDisplayOnly: true })

async function start($: Engine, on: On) {
  on('command.run', () => ({ text: 'the command ran' }) as never)
  return session($, on, { agents: [row('helper-a')] })
}

const state = (w: World) => coreState(w) as CoreState
/** what a ping that never was leaves behind: no call, nothing in flight, no count and no line */
const trace = (w: World) => [w.calls.length, state(w).pings, state(w).helpers['helper-a']?.pings, w.files.has(LOG)]
const NO_TRACE = [0, {}, 0, false]

/** a gate: what waits on it goes on when it is opened */
function gate() {
  let open = () => {}
  const opened = new Promise<void>(resolve => (open = resolve))
  return { open: () => open(), opened }
}

/** holds the read of the clock that comes just before the first ping's call: the first one after the write of its launch */
function holdBeforeCall(w: World) {
  const held = { ...gate(), isHeld: false }
  let isNext = false
  w.onStateSet = e => {
    const value = (e as unknown as { value?: CoreState }).value
    if (e.key === 'core' && value !== undefined && value !== null && Object.keys(value.pings).length > 0 && !held.isHeld) isNext = true
  }
  w.onClockNow = () => {
    if (!isNext) return
    isNext = false
    held.isHeld = true
    return held.opened
  }
  return held
}

describe('a ping whose call has not begun does not begin', () => {
  test('`off` while a tick waits for its reads: the tick launches nothing', async ($, on) => {
    const w = await start($, on)
    await at(w, 265 * SECOND)
    const root = gate()
    w.onRoot = () => root.opened
    await at(w, 270 * SECOND)
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    w.onRoot = undefined
    root.open()
    await w.clock.settle()
    expect(state(w).lastTickAt).toBe(1_270_000)
    expect(trace(w)).toEqual(NO_TRACE)
  })

  test('`off` while a launch waits for its save', async ($, on) => {
    const w = await start($, on)
    await at(w, 265 * SECOND)
    w.stateSetMs = 2000
    await at(w, 270 * SECOND)
    const answered = type($, 'off')
    await at(w, 276 * SECOND)
    expect(await answered).toEqual(shown(SWITCH_TEXTS.OFF))
    expect(trace(w)).toEqual(NO_TRACE)
    expect(state(w).pingsOff).toBe(true)
  })

  test('`off` while a launch waits for the clock before its call: no call, no `refused` line, and the slot is free', async ($, on) => {
    const w = await start($, on)
    const held = holdBeforeCall(w)
    await at(w, 270 * SECOND)
    expect([held.isHeld, w.calls.length, Object.keys(state(w).pings)]).toEqual([true, 0, ['helper-a@1270000']])
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    held.open()
    await w.clock.settle()
    expect(trace(w)).toEqual(NO_TRACE)
    // the helper stays due: the next tick after `on` sends it.
    await type($, 'on')
    await at(w, 275 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  test('`off` whose write fails, while a launch waits for the clock: no call all the same', async ($, on) => {
    const w = await start($, on)
    const held = holdBeforeCall(w)
    await at(w, 270 * SECOND)
    w.isStateBroken = true
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF_NOT_SAVED))
    held.open()
    await w.clock.settle()
    expect(w.calls).toEqual([])
  })

  test('`off` and then `on` before the clock answers: the pings are on, so the ping goes', async ($, on) => {
    const w = await start($, on)
    const held = holdBeforeCall(w)
    await at(w, 270 * SECOND)
    await type($, 'off')
    await type($, 'on')
    held.open()
    await w.clock.settle()
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })
})

describe('a ping whose call has begun runs to its end', () => {
  test('its result is logged with its cost, and no other ping follows', { timeoutMs: LONG }, async ($, on) => {
    const w = await start($, on)
    answer(w, 'helper-a', 'held')
    await at(w, 270 * SECOND)
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    await release(w, 'helper-a')
    expect(logLines(w).map(one => [one.event, one.outcome, one.cost])).toEqual([['ping', 'reused', 6125]])
    await at(w, 600 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })

  test('a refusal of it is still noted as one', async ($, on) => {
    const w = await start($, on)
    answer(w, 'helper-a', 'held')
    await at(w, 270 * SECOND)
    await type($, 'off')
    await release(w, 'helper-a', thrown())
    expect(logLines(w).map(one => [one.event, one.reason])).toEqual([['skip', 'refused']])
  })
})

describe('`on` while its write is under way', () => {
  test('no ping launches until the write has landed', async ($, on) => {
    const w = await start($, on)
    await type($, 'off')
    await at(w, 269 * SECOND)
    w.stateSetMs = 3000
    const answered = type($, 'on')
    await at(w, 271 * SECOND)
    w.stateSetMs = undefined
    // the write landed at 272 s. a ping that the tick at 270 s had launched would be sent by now.
    await at(w, 274 * SECOND)
    expect(await answered).toEqual(shown(SWITCH_TEXTS.ON))
    expect([w.calls, state(w).pings]).toEqual([[], {}])
    await at(w, 280 * SECOND)
    expect(callsOf(w, 'helper-a').map(one => one.at)).toEqual([1_275_000])
  })

  test('an `off` typed meanwhile wins', async ($, on) => {
    const w = await start($, on)
    await type($, 'off')
    w.stateSetMs = 3000
    const first = type($, 'on')
    await w.clock.settle()
    const second = type($, 'off')
    await at(w, 20 * SECOND)
    w.stateSetMs = undefined
    await first
    expect(await second).toEqual(shown(SWITCH_TEXTS.ALREADY_OFF))
    await at(w, 280 * SECOND)
    expect([w.calls, state(w).pingsOff]).toEqual([[], true])
  })
})

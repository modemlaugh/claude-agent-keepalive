// how long the session's switch holds: a reload, a compaction, a new session id
// and a state left in $.state. docs/design.md, "The switch for a session",
// "What each event does".
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { initialState } from '../hooks/core'
import { SWITCH_TEXTS } from '../hooks/core/session-switch'
import type { CoreState } from '../types'
import {
  LONG, PLUGIN, SECOND, SESSION,
  acrossReload, answer, at, callsOf, coreState, endSession, logLines, logOf, row, session, startAgain, statusLine,
} from './engine-harness'
import type { Kept, Options, World } from './engine-harness'

const type = ($: Engine, args: string) =>
  $.command.run({ command: PLUGIN, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
const shown = (text: string) => ({ text, isTextDisplayOnly: true })

async function start($: Engine, on: On, options: Options = {}) {
  on('command.run', () => ({ text: 'the command ran' }) as never)
  return session($, on, { agents: [row('helper-a')], ...options })
}

const state = (w: World) => coreState(w) as CoreState

describe('the same session id keeps the choice', () => {
  acrossReload('after a reload the pings stay off, and the ping left in flight is closed', { timeoutMs: LONG }, async ($, on, kept) => {
    const w = await start($, on, { kept })
    answer(w, 'helper-a', 'held')
    await at(w, 270 * SECOND)
    await type($, 'off')
    return w
  }, async ($, on, kept) => {
    const w = await start($, on, { kept })
    await at(w, 600 * SECOND)
    expect([w.calls, state(w).pingsOff, state(w).pings]).toEqual([[], true, {}])
    expect(logLines(w).map(one => [one.event, one.reason])).toEqual([['ping', 'reload']])
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.ALREADY_OFF))
  })

  test('a compaction keeps it', async ($, on) => {
    on('session.compact', () => ({ skip: 'no compaction in the test' }) as never)
    const w = await start($, on)
    await type($, 'off')
    await $.session.compact({ trigger: 'manual', messages: [] })
    await at(w, 280 * SECOND)
    expect([w.calls, state(w).pingsOff]).toEqual([[], true])
  })

  test('a session start that comes again keeps it', async ($, on) => {
    const w = await start($, on)
    await type($, 'off')
    await startAgain($)
    await at(w, 280 * SECOND)
    expect([w.calls, state(w).pingsOff]).toEqual([[], true])
  })
})

describe('an engine call that fails does not fail the command', () => {
  test('the session id cannot be read: `off` holds', async ($, on) => {
    const w = await start($, on)
    w.isSessionIdBroken = true
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    await at(w, 280 * SECOND)
    expect([w.calls, state(w).pingsOff]).toEqual([[], true])
  })

  test('the clock does not answer: `off` and `on` are answered and saved', async ($, on) => {
    const w = await start($, on)
    w.onClockNow = () => {
      throw new Error('no clock in the test')
    }
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    expect(state(w).pingsOff).toBe(true)
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.ON))
    expect(state(w).pingsOff).toBeUndefined()
  })
})

describe('with a clock that fails', () => {
  test('`off` and `on` ask for no new drawing, also when the last one has the mark', async ($, on) => {
    const w = await start($, on)
    await at(w, 272 * SECOND)
    expect(await statusLine($, w, 'base')).toBe('base ♨️1')
    const before = w.redraws.length
    w.onClockNow = () => {
      throw new Error('no clock in the test')
    }
    await type($, 'off')
    await type($, 'on')
    expect(w.redraws).toHaveLength(before)
  })
})

describe('a new session id has the pings on', () => {
  for (const reason of ['clear', 'resume'] as const) {
    test(`after a ${reason} the next tick pings`, async ($, on) => {
      const w = await start($, on)
      await type($, 'off')
      await endSession($, w, reason, 'session-2')
      await at(w, 270 * SECOND)
      expect([state(w).session, state(w).pingsOff, callsOf(w, 'helper-a').length]).toEqual(['session-2', undefined, 1])
      expect(logOf(w, 'session-2').map(one => one.event)).toEqual(['ping'])
    })
  }

  test('an id that changes with no end of the session, seen at a tick', async ($, on) => {
    const w = await start($, on)
    await type($, 'off')
    w.sessionId = 'session-2'
    await at(w, 270 * SECOND)
    expect([state(w).pingsOff, callsOf(w, 'helper-a').length]).toEqual([undefined, 1])
  })

  test('`off` typed right after a /clear, before any tick, is the new session\'s', async ($, on) => {
    const w = await start($, on)
    await endSession($, w, 'clear', 'session-2')
    expect(await type($, 'off')).toEqual(shown(SWITCH_TEXTS.OFF))
    await at(w, 280 * SECOND)
    expect([state(w).session, state(w).pingsOff, w.calls]).toEqual(['session-2', true, []])
  })

  test('`on` typed right after a /clear says that they are on already', async ($, on) => {
    const w = await start($, on)
    await type($, 'off')
    await endSession($, w, 'clear', 'session-2')
    expect(await type($, 'on')).toEqual(shown(SWITCH_TEXTS.ALREADY_ON))
    await at(w, 270 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
  })
})

describe('a state left in $.state', () => {
  /** what a session finds in $.state at its start */
  const left = (value: unknown): Kept => ({ state: new Map([['agent-keepalive/core/', { value, version: 1 }]]), files: new Map(), store: new Map(), agents: [], now: null })

  for (const [name, value, isOff] of [
    ['of this session, off', { ...initialState(SESSION), pingsOff: true }, true],
    ['of this session, with `pingsOff` false', { ...initialState(SESSION), pingsOff: false }, false],
    ['of this session, with no `pingsOff`', initialState(SESSION), false],
    ['of another session, off', { ...initialState('session-0'), pingsOff: true }, false],
    // the long back-off shows that it is not resumed: resumed, it would hold the ping back.
    ['with a `pingsOff` that is not a boolean', { ...initialState(SESSION), pingsOff: 'false', backoffUntil: 9_000_000 }, false],
  ] as const) {
    test(`${name}: the pings are ${isOff ? 'off' : 'on'}`, async ($, on) => {
      const w = await start($, on, { kept: left(value) })
      await at(w, 270 * SECOND)
      expect(callsOf(w, 'helper-a')).toHaveLength(isOff ? 0 : 1)
      expect(await type($, 'off')).toEqual(shown(isOff ? SWITCH_TEXTS.ALREADY_OFF : SWITCH_TEXTS.OFF))
    })
  }
})

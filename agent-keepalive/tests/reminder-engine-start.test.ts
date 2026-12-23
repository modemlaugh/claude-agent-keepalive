// the pop-up as a session starts: docs/design.md, "The reminder", "At a
// session's start".
import { describe, expect, test } from 'claude-code/testing'
import { POPUP } from '../hooks/core/reminder'
import { T0, callsOf, claimByNewCopy, row, startAgain } from './engine-harness'
import { DAY, gate, reminderWrites, seen } from './optimize-harness'
import type { Optimize } from './optimize-harness'
import { NOW, beside, popups, start, stored } from './reminder-harness'

const HOUR = 3_600_000
const SHOWN = { text: POPUP.text, timeoutMs: 15_000 }

describe('when the pop-up shows', () => {
  test('a session start with no audit on record shows it once, for fifteen seconds, and writes its date', async ($, on) => {
    const o = await start($, on)
    expect(popups(o)).toEqual([SHOWN])
    expect(stored(o.w)).toEqual({ shownAt: NOW })
  })

  test('none shows one day before an audit is due', async ($, on) => {
    const o = await start($, on, { reminder: { auditAt: NOW - 29 * DAY } })
    expect(popups(o)).toEqual([])
  })

  test('one shows on the day an audit is due', async ($, on) => {
    const o = await start($, on, { reminder: { auditAt: NOW - 30 * DAY } })
    expect(popups(o)).toEqual([SHOWN])
  })

  test('the sessions of twenty four hours show one between them', async ($, on) => {
    const o = await start($, on)
    const shown = [popups(o).length]
    for (const later of [HOUR, 24 * HOUR - 60_000, 24 * HOUR]) {
      o.w.clockShift = NOW + later - o.w.clock.now()
      await startAgain($, true)
      await o.w.clock.settle()
      shown.push(popups(o).length)
    }
    expect(shown).toEqual([1, 1, 1, 2])
  })

  for (const [theirs, value] of [
    ['its own pop-up', { shownAt: NOW }],
    ['a choice of the user', { days: 7 }],
  ] as const) {
    test(`a start shows none when another session writes ${theirs} first, and does not try again`, async ($, on) => {
      const o = await start($, on, { isInteractive: false })
      // between this start's read and its write
      o.onReminderWrite = () => beside(o.w, value)
      await startAgain($, true)
      await o.w.clock.settle()
      expect(popups(o)).toEqual([])
      expect(stored(o.w)).toEqual(value)
      expect(reminderWrites(o)).toHaveLength(1)
    })
  }

  test('two starts at once in one copy show one', async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    // both read before either writes
    const reading = gate()
    o.holdReminder = (event) => (event === 'store.get' ? reading.wait() : undefined)
    await Promise.all([startAgain($, true), startAgain($, true)])
    await o.w.clock.settle()
    expect(reading.count).toBe(2)
    reading.open()
    await o.w.clock.settle()
    expect(popups(o)).toEqual([SHOWN])
  })

  test("a session with no person at the prompt neither reads nor writes the reminder's value", async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    await o.w.clock.settle()
    expect(popups(o)).toEqual([])
    expect(o.w.storeKeys).not.toContain('reminder')
  })

  test('none shows and nothing is written when the reminder is off', async ($, on) => {
    const o = await start($, on, { reminder: { isOn: false } })
    expect(popups(o)).toEqual([])
    expect(reminderWrites(o)).toEqual([])
  })

  for (const version of ['2.1.338', 'throws']) {
    test(`a copy that cannot tell it is new enough (${version}) makes no call but the warning's`, async ($, on) => {
      const o = await start($, on, { version })
      expect(o.w.toasts).toHaveLength(1)
      expect(o.w.toasts[0]).toContain('2.1.339')
      expect([...new Set(seen(o).map((one) => one.event))].sort()).toEqual(['session.version', 'ui.toast'])
    })
  }

  test('a copy that another one replaced shows none, and writes no date', async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    claimByNewCopy(o.w)
    await o.w.clock.advance(5_000)
    expect(o.w.stateRefusals).toHaveLength(1)
    // the new copy writes again each time this one tries to take the state back
    o.w.onStateSet = () => void claimByNewCopy(o.w)
    await startAgain($, true)
    await o.w.clock.settle()
    expect(popups(o)).toEqual([])
    expect(reminderWrites(o)).toEqual([])
  })

  test('a date in the future shows none, and is written as now', async ($, on) => {
    const o = await start($, on, { reminder: { auditAt: NOW + 900 * DAY } })
    expect(popups(o)).toEqual([])
    expect(stored(o.w)).toEqual({ auditAt: NOW })
  })
})

// a helper that waits since the session's start is due for a ping 270 s later.
// the test fails too when a rejection is left unhandled.
describe('what fails at a start', () => {
  const waiting = { isInteractive: false, agents: [row('a1', { at: NOW })] }

  for (const [what, breaks] of [
    ['a read of the store that fails', (o: Optimize) => (o.fails = (event, input) => event === 'store.get' && input.key === 'reminder')],
    ['a write of the store that fails', (o: Optimize) => (o.fails = (event, input) => event === 'store.set' && input.key === 'reminder')],
    ['a read that the store answers without a version', (o: Optimize) => (o.isUnversioned = true)],
  ] as const) {
    test(`${what} shows no pop-up, and a waiting helper is still pinged`, async ($, on) => {
      const o = await start($, on, waiting)
      breaks(o)
      await startAgain($, true)
      await o.w.clock.settle()
      expect(popups(o)).toEqual([])
      await o.w.clock.set(T0 + 270_000)
      expect(callsOf(o.w, 'a1')).toHaveLength(1)
    })
  }

  test('a pop-up that fails is no failure of the start, and a waiting helper is still pinged', async ($, on) => {
    const o = await start($, on, waiting)
    o.fails = (event) => event === 'ui.toast'
    await startAgain($, true)
    await o.w.clock.settle()
    expect(popups(o)).toEqual([SHOWN])
    expect(o.w.toasts).toEqual([])
    expect(stored(o.w)).toEqual({ shownAt: NOW })
    await o.w.clock.set(T0 + 270_000)
    expect(callsOf(o.w, 'a1')).toHaveLength(1)
  })

  test("a clock that fails at the reminder's read shows none, and the store is not read", async ($, on) => {
    // without a data folder the start reads the clock for the reminder alone
    const o = await start($, on, { isInteractive: false, hookEnv: {} })
    let reads = 0
    o.w.onClockNow = () => {
      if (++reads === 1) throw new Error('the clock is not available in the test')
    }
    await startAgain($, true)
    await o.w.clock.settle()
    expect(reads).toBe(1)
    expect(popups(o)).toEqual([])
    expect(o.w.storeKeys).not.toContain('reminder')
  })

  test('a store that does not answer holds up neither the start nor the ticks', async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    const reading = gate()
    o.holdReminder = (event) => (event === 'store.get' ? reading.wait() : undefined)
    const timers = o.w.timers.length
    let isStarted = false
    void startAgain($, true).then(() => (isStarted = true))
    await o.w.clock.settle()
    expect(reading.count).toBe(1)
    expect(isStarted).toBe(true)
    expect(o.w.timers.slice(timers)).toEqual([{ event: 'clock.every', ms: 5_000 }])
    reading.open()
    await o.w.clock.settle()
    expect(popups(o)).toEqual([SHOWN])
  })
})

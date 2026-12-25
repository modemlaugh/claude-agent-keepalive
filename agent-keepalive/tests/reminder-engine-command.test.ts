// `/agent-keepalive reminder`: docs/design.md, "The reminder", "The reminder's
// command".
import { describe, expect, test } from 'claude-code/testing'
import { REMINDER_TEXTS } from '../hooks/core/reminder'
import { T0, acrossReload, callsOf, claimByNewCopy, row, startAgain } from './engine-harness'
import { DAY, analyze, command, log, look, prompt, reminderWrites, seen } from './optimize-harness'
import { row as logRow } from './optimize-fixtures'
import { NOW, beside, popups, start, stored, type } from './reminder-harness'

const NAMES = ['agent-keepalive', 'agent-keepalive:agent-keepalive']
const DEC_1 = Date.UTC(2026, 11, 1)
const DEC_20 = Date.UTC(2026, 11, 20)

const ANSWERS = [
  {
    words: '',
    given: 'no audit',
    before: undefined,
    after: undefined,
    text: 'The reminder is on: it comes 30 days after each audit. No audit is recorded on this computer yet. A reminder is due now: it shows when a session starts, at most once a day.',
  },
  {
    words: '',
    given: 'an audit',
    before: { auditAt: DEC_1 },
    after: { auditAt: DEC_1 },
    text: 'The reminder is on: it comes 30 days after each audit. The last audit ran on 2026-12-01 (UTC). The next reminder is due on 2026-12-31 (UTC).',
  },
  {
    words: '7',
    given: 'an audit',
    before: { auditAt: DEC_1 },
    after: { auditAt: DEC_1, days: 7, isOn: true },
    text: 'Saved. The reminder is on: it comes 7 days after each audit. The last audit ran on 2026-12-01 (UTC). A reminder is due now: it shows when a session starts, at most once a day.',
  },
  {
    words: '90',
    given: 'no audit',
    before: undefined,
    after: { days: 90, isOn: true },
    text: 'Saved. The reminder is on: it comes 90 days after each audit. No audit is recorded on this computer yet. A reminder is due now: it shows when a session starts, at most once a day.',
  },
  {
    words: 'off',
    given: 'an audit',
    before: { auditAt: DEC_1 },
    after: { auditAt: DEC_1, isOn: false },
    text: 'Saved. The reminder is off. The last audit ran on 2026-12-01 (UTC). To turn it on again, 30 days after each audit: /agent-keepalive reminder on',
  },
  {
    words: 'off',
    given: 'no audit',
    before: undefined,
    after: { isOn: false },
    text: 'Saved. The reminder is off. No audit is recorded on this computer yet. To turn it on again, 30 days after each audit: /agent-keepalive reminder on',
  },
  {
    words: 'on',
    given: 'it off, with 7 days and an audit',
    before: { auditAt: DEC_20, days: 7, isOn: false },
    after: { auditAt: DEC_20, days: 7, isOn: true },
    text: 'Saved. The reminder is on: it comes 7 days after each audit. The last audit ran on 2026-12-20 (UTC). The next reminder is due on 2026-12-27 (UTC).',
  },
  {
    words: 'on',
    given: 'it off and no audit',
    before: { isOn: false },
    after: { isOn: true },
    text: 'Saved. The reminder is on: it comes 30 days after each audit. No audit is recorded on this computer yet. A reminder is due now: it shows when a session starts, at most once a day.',
  },
]

describe('each form is answered by the plugin, for the person alone', () => {
  for (const name of NAMES) {
    for (const { words, given, before, after, text } of ANSWERS) {
      const typed = `${name} reminder ${words}`.trim()
      test(`answers "${typed}", given ${given}`, async ($, on) => {
        const o = await start($, on, { isInteractive: false, reminder: before })
        expect(await type($, words, name)).toEqual({ text, isTextDisplayOnly: true })
        expect(o.commands).toEqual([])
        expect(stored(o.w)).toEqual(after)
      })
    }
  }
})

describe('what is no form, and what is not the reminder', () => {
  for (const words of ['0', '366', '1.5', 'soon', '030', 'OFF', '7 on']) {
    test(`reminder ${words} changes nothing and makes no call of the store`, async ($, on) => {
      const o = await start($, on, { isInteractive: false })
      const before = seen(o).length
      expect((await type($, words)).text).toBe(REMINDER_TEXTS.FORMS)
      expect(seen(o).slice(before).filter((one) => one.event.startsWith('store.'))).toEqual([])
    })
  }

  for (const args of ['', 'help', 'Reminder']) {
    const typed = `/agent-keepalive ${args}`.trim()
    test(`"${typed}" goes on to the skill, with no call of the store`, async ($, on) => {
      const o = await start($, on, { isInteractive: false })
      const before = seen(o).length
      expect((await command($, args)).text).toBe('the command ran')
      expect(seen(o).slice(before).filter((one) => one.event.startsWith('store.'))).toEqual([])
    })
  }
})

describe('a choice that cannot be saved or read', () => {
  test('a read of the store that fails is said, and nothing is written', async ($, on) => {
    const o = await start($, on, { isInteractive: false, reminder: { days: 30 } })
    o.fails = (event) => event === 'store.get'
    expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
    expect(reminderWrites(o)).toEqual([])
    expect(stored(o.w)).toEqual({ days: 30 })
  })

  test('a write of the store that fails is said, and is not tried again', async ($, on) => {
    const o = await start($, on, { isInteractive: false, reminder: { days: 30 } })
    o.fails = (event) => event === 'store.set'
    expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
    expect(reminderWrites(o)).toHaveLength(1)
    expect(stored(o.w)).toEqual({ days: 30 })
  })

  test("another session's write before each of three tries is said, and no fourth is made", async ($, on) => {
    const o = await start($, on, { isInteractive: false, reminder: { days: 90 } })
    o.onReminderWrite = () => beside(o.w, { days: 90 })
    expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
    expect(reminderWrites(o)).toHaveLength(3)
    expect(stored(o.w)).toEqual({ days: 90 })
  })

  test('a clock that fails is said, and nothing is written', async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    o.w.onClockNow = () => {
      throw new Error('the clock is not available in the test')
    }
    expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
    expect(stored(o.w)).toBeUndefined()
  })

  for (const answered of [NaN, Infinity]) {
    test(`a clock that answers ${answered} is said, and nothing is written`, async ($, on) => {
      const o = await start($, on, { isInteractive: false, reminder: { auditAt: DEC_1 } })
      o.w.clockShift = answered
      expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
      expect(reminderWrites(o)).toEqual([])
      expect(stored(o.w)).toEqual({ auditAt: DEC_1 })
    })
  }

  test("a write that loses once is made again on the other session's value", async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    let tries = 0
    o.onReminderWrite = () => {
      if (++tries === 1) beside(o.w, { auditAt: NOW - 1_000 })
    }
    expect((await type($, '7')).text).toBe(
      'Saved. The reminder is on: it comes 7 days after each audit. The last audit ran on 2026-12-22 (UTC). The next reminder is due on 2026-12-29 (UTC).',
    )
    expect(stored(o.w)).toEqual({ auditAt: NOW - 1_000, days: 7, isOn: true })
  })

  test('a state that cannot be read is said', async ($, on) => {
    const o = await start($, on, { isInteractive: false, reminder: { days: 30 } })
    o.fails = (event) => event === 'store.get'
    expect((await type($)).text).toBe(REMINDER_TEXTS.NOT_READ)
    expect(reminderWrites(o)).toEqual([])
  })
})

describe('a copy that does nothing passes the command on', () => {
  for (const version of ['2.1.338', 'throws']) {
    test(`a copy that cannot tell it is new enough (${version})`, async ($, on) => {
      const o = await start($, on, { isInteractive: false, version })
      expect((await type($)).text).toBe('the command ran')
      expect(o.w.storeKeys).toEqual([])
    })
  }

  test('a copy that another one replaced', async ($, on) => {
    const o = await start($, on, { isInteractive: false })
    claimByNewCopy(o.w)
    await o.w.clock.advance(5_000)
    expect(o.w.stateRefusals).toHaveLength(1)
    const before = seen(o).length
    expect((await type($)).text).toBe('the command ran')
    expect(seen(o).slice(before).filter((one) => one.event.startsWith('store.'))).toEqual([])
  })
})

acrossReload(
  'the reminder that was turned off stays off in a new copy',
  {},
  async ($, on, kept) => {
    const o = await start($, on, { kept, isInteractive: false })
    await type($, 'off')
    return o.w
  },
  async ($, on, kept) => {
    const o = await start($, on, { kept })
    expect(popups(o)).toEqual([])
    expect((await type($)).text).toBe(
      'The reminder is off. No audit is recorded on this computer yet. To turn it on again, 30 days after each audit: /agent-keepalive reminder on',
    )
  },
)

test("the calibration and the reminder leave each other's value alone", async ($, on) => {
  const calibration = { pingAfterMs: 270_000, delays: [], lateness: [] }
  const o = await start($, on, {
    isInteractive: false,
    store: { 'calibration-from': calibration },
    reminder: { auditAt: NOW - 40 * DAY },
    agents: [row('a1', { at: NOW })],
  })
  await startAgain($, true)
  await o.w.clock.set(T0 + 270_000)
  expect(callsOf(o.w, 'a1')).toHaveLength(1)
  // the ping's sample is in the calibration, and the pop-up's date alone is new in the reminder
  const afterPing = o.w.store.get('calibration-from')
  expect(afterPing).toEqual({ pingAfterMs: 270_000, delays: [0], lateness: Array(20).fill(0) })
  expect(stored(o.w)).toEqual({ auditAt: NOW - 40 * DAY, shownAt: NOW })
  expect(reminderWrites(o)).toHaveLength(1)
  const before = seen(o).length
  await type($, '7')
  expect(o.w.store.get('calibration-from')).toEqual(afterPing)
  expect(seen(o).slice(before).filter((one) => one.input.key === 'calibration-from')).toEqual([])
  expect(stored(o.w)).toEqual({ auditAt: NOW - 40 * DAY, shownAt: NOW, days: 7, isOn: true })
})

test('the pop-up and the command call no model and open no log', async ($, on) => {
  const o = await start($, on, { isInteractive: false })
  log(o, 'p/s.jsonl', [logRow('a', 0, { w: 100_000 })])
  const before = seen(o).length
  await startAgain($, true)
  await o.w.clock.settle()
  expect(popups(o)).toHaveLength(1)
  for (const words of ['', '7', 'off', 'on', 'bad']) await type($, words)
  const calls = seen(o).slice(before)
  expect(calls.filter((one) => ['model.complete', 'model.fork', 'agent.spawn', 'settings.read', 'fs.write'].includes(one.event))).toEqual([])
  const underProjects = calls.filter(
    (one) => (one.event === 'fs.read' || one.event === 'fs.list') && /\/projects(\/|$)/.test(String(one.input.path)),
  )
  expect(underProjects).toEqual([])
})

test('the reminder command leaves the OK to read the logs as it was', async ($, on) => {
  const o = await start($, on, { isInteractive: false })
  log(o, 'p/s.jsonl', [logRow('a', 0, { w: 100_000 })])
  await command($)
  await look($)
  await prompt($)
  expect((await type($, '7')).text).toContain('Saved.')
  expect(await analyze($)).toContain('# Prompt cache lifetime: the last 30 days')
})

import { describe, expect, test } from 'claude-code/testing'
import { auditedAt, changedBy, formOf, POPUP, REMINDER_KEY, REMINDER_TEXTS, reminderText } from '../hooks/core/reminder'
import type { Reminder } from '../hooks/core/reminder'

const N = Date.UTC(2026, 11, 22, 12)
const D = 86_400_000
const A = Date.UTC(2026, 11, 1, 12)

describe("The reminder's command", () => {
  test('each form is known under both names', () => {
    for (const name of ['agent-keepalive', 'agent-keepalive:agent-keepalive']) {
      for (const args of ['reminder', '  reminder  ']) expect(formOf(name, args)).toEqual({ to: 'say' })
      for (const to of ['off', 'on']) expect(formOf(name, `reminder ${to}`)).toEqual({ to })
      for (const days of [1, 365]) expect(formOf(name, `reminder ${days}`)).toEqual({ to: 'days', days })
      expect(formOf(name, 'reminder\t30')).toEqual({ to: 'days', days: 30 })
    }
  })
  test('any other word gives the forms', () => {
    for (const args of ['0', '366', '1.5', '-1', '030', '1e2', 'soon', 'OFF', 'off now', '30 days', '٣'])
      expect(formOf('agent-keepalive', `reminder ${args}`), args).toEqual({ to: 'forms' })
  })
  test("another command is not the reminder's", () => {
    for (const args of ['', 'Reminder', 'reminders', 'reminder7', 'optimize', 'now reminder'])
      expect(formOf('agent-keepalive', args)).toBe(null)
    for (const name of ['compact', 'other:agent-keepalive']) expect(formOf(name, 'reminder')).toBe(null)
  })
  test('off and on keep the days and the dates', () => {
    const before = { auditAt: 1, shownAt: 2, days: 7 }
    const off = changedBy(before, { to: 'off' })
    expect(off).toEqual({ auditAt: 1, shownAt: 2, days: 7, isOn: false })
    expect(changedBy(off, { to: 'on' })).toEqual({ auditAt: 1, shownAt: 2, days: 7, isOn: true })
    expect(changedBy({}, { to: 'on' })).toEqual({ isOn: true })
    for (const to of ['say', 'forms'] as const) expect(changedBy(before, { to })).toEqual(before)
    expect(before).toEqual({ auditAt: 1, shownAt: 2, days: 7 })
  })
  test('a number of days turns it on', () => {
    expect(changedBy({ days: 7, isOn: false }, { to: 'days', days: 90 })).toEqual({ days: 90, isOn: true })
  })
  test("an audit's date takes the place of the last one and nothing else changes", () => {
    const before = { auditAt: 1, shownAt: 2, days: 7, isOn: false }
    expect(auditedAt(before, N)).toEqual({ auditAt: N, shownAt: 2, days: 7, isOn: false })
    expect(before).toEqual({ auditAt: 1, shownAt: 2, days: 7, isOn: false })
  })
  test('the answers are those of the design', () => {
    const rows: [Reminder, boolean, string][] = [
      [{}, false, 'The reminder is on: it comes 30 days after each audit. No audit is recorded on this computer yet. A reminder is due now: it shows when a session starts, at most once a day.'],
      [{ auditAt: A }, false, 'The reminder is on: it comes 30 days after each audit. The last audit ran on 2026-12-01 (UTC). The next reminder is due on 2026-12-31 (UTC).'],
      [{ auditAt: A, days: 7, isOn: true }, true, 'Saved. The reminder is on: it comes 7 days after each audit. The last audit ran on 2026-12-01 (UTC). A reminder is due now: it shows when a session starts, at most once a day.'],
      [{ days: 90, isOn: true }, true, 'Saved. The reminder is on: it comes 90 days after each audit. No audit is recorded on this computer yet. A reminder is due now: it shows when a session starts, at most once a day.'],
      [{ auditAt: A, isOn: false }, true, 'Saved. The reminder is off. The last audit ran on 2026-12-01 (UTC). To turn it on again, 30 days after each audit: /agent-keepalive reminder on'],
      [{ isOn: false }, true, 'Saved. The reminder is off. No audit is recorded on this computer yet. To turn it on again, 30 days after each audit: /agent-keepalive reminder on'],
      [{ auditAt: Date.UTC(2026, 11, 20, 12), days: 7, isOn: true }, true, 'Saved. The reminder is on: it comes 7 days after each audit. The last audit ran on 2026-12-20 (UTC). The next reminder is due on 2026-12-27 (UTC).'],
      [{ isOn: true }, true, 'Saved. The reminder is on: it comes 30 days after each audit. No audit is recorded on this computer yet. A reminder is due now: it shows when a session starts, at most once a day.'],
    ]
    for (const [reminder, saved, text] of rows) expect(reminderText(reminder, N, saved)).toBe(text)
  })
  test('one day is singular and the due day is no longer next', () => {
    expect(reminderText({ days: 1, auditAt: N }, N, false)).toBe('The reminder is on: it comes 1 day after each audit. The last audit ran on 2026-12-22 (UTC). The next reminder is due on 2026-12-23 (UTC).')
    expect(reminderText({ days: 1, auditAt: N - D }, N, false)).toBe('The reminder is on: it comes 1 day after each audit. The last audit ran on 2026-12-21 (UTC). A reminder is due now: it shows when a session starts, at most once a day.')
  })
  test('the fixed texts and pop-up are those of the design', () => {
    expect(REMINDER_KEY).toBe('reminder')
    expect(POPUP).toEqual({ text: 'An audit of your prompt cache settings is due: /agent-keepalive optimize. To turn this reminder off: /agent-keepalive reminder off', timeoutMs: 15000 })
    expect(REMINDER_TEXTS).toEqual({
      FORMS: 'Nothing was changed. The forms of this command:\n/agent-keepalive reminder: says whether the reminder is on, and when it comes\n/agent-keepalive reminder <days>: reminds you that many days after each audit, 1 to 365, and turns the reminder on\n/agent-keepalive reminder off: turns it off\n/agent-keepalive reminder on: turns it on again',
      NOT_SAVED: 'The choice was not saved: the plugin could not write its store. Type the command again to try once more.',
      NOT_READ: 'The plugin could not read its store, so it does not know how the reminder is set.',
    })
  })
})

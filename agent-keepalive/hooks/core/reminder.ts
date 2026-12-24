// the core of the reminder to run `/agent-keepalive optimize`: pure functions
// over plain data. no `$`, no clock, no I/O. docs/design.md, "The reminder", is
// the specification, and "The interface of the reminder" there lists the exports.
import { COMMANDS } from './optimize'

export const REMINDER_KEY = 'reminder'
export const REMINDER_TEXTS = {
  FORMS:
    'Nothing was changed. The forms of this command:\n' +
    '/agent-keepalive reminder: says whether the reminder is on, and when it comes\n' +
    '/agent-keepalive reminder <days>: reminds you that many days after each audit, 1 to 365, and turns the reminder on\n' +
    '/agent-keepalive reminder off: turns it off\n' +
    '/agent-keepalive reminder on: turns it on again',
  NOT_SAVED: 'The choice was not saved: the plugin could not write its store. Type the command again to try once more.',
  NOT_READ: 'The plugin could not read its store, so it does not know how the reminder is set.',
}
export const POPUP: { text: string; timeoutMs: number } = {
  text: 'An audit of your prompt cache settings is due: /agent-keepalive optimize. To turn this reminder off: /agent-keepalive reminder off',
  timeoutMs: 15000,
}

export type Reminder = { auditAt?: number; shownAt?: number; days?: number; isOn?: boolean }
export type Form = { to: 'say' } | { to: 'days'; days: number } | { to: 'on' } | { to: 'off' } | { to: 'forms' }

const DAY = 86_400_000

export function reminderOf(value: unknown, now: number): Reminder {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const stored = value as Record<string, unknown>
  const reminder: Reminder = {}
  for (const field of ['auditAt', 'shownAt'] as const) {
    const date = stored[field]
    if (typeof date === 'number' && Number.isSafeInteger(date) && date >= 0) reminder[field] = Math.min(date, now)
  }
  const days = stored.days
  if (typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 365) reminder.days = days
  if (typeof stored.isOn === 'boolean') reminder.isOn = stored.isOn
  return reminder
}

function isDue(reminder: Reminder, now: number): boolean {
  return reminder.isOn !== false && (reminder.auditAt === undefined || now - reminder.auditAt >= (reminder.days ?? 30) * DAY) // held by a test
}

// planted for a proof run: no test calls this
export const plantedGap = (days: number): boolean => days < 1

export function atStart(value: unknown, now: number): { isShown: boolean; write?: Reminder } {
  const reminder = reminderOf(value, now)
  const isShown = isDue(reminder, now) && (reminder.shownAt === undefined || now - reminder.shownAt >= DAY)
  if (isShown) return { isShown, write: { ...reminder, shownAt: now } }
  // compare only valid dates: invalid values count as absent, not as repairs.
  const stored = reminderOf(value, Number.MAX_SAFE_INTEGER)
  if (stored.auditAt !== reminder.auditAt || stored.shownAt !== reminder.shownAt) return { isShown, write: reminder }
  return { isShown }
}

export function formOf(command: string, args: string): Form | null {
  if (!COMMANDS.includes(command)) return null
  const words = args.trim().split(/\s+/)
  if (words[0] !== 'reminder') return null
  if (words.length === 1) return { to: 'say' }
  if (words.length !== 2) return { to: 'forms' }
  const word = words[1]!
  if (word === 'on' || word === 'off') return { to: word }
  if (/^[1-9][0-9]*$/.test(word) && Number(word) <= 365) return { to: 'days', days: Number(word) }
  return { to: 'forms' }
}

export function changedBy(reminder: Reminder, form: Form): Reminder {
  if (form.to === 'days') return { ...reminder, days: form.days, isOn: true }
  if (form.to === 'on' || form.to === 'off') return { ...reminder, isOn: form.to === 'on' }
  return reminder
}

export function auditedAt(reminder: Reminder, now: number): Reminder {
  return { ...reminder, auditAt: now }
}

function dateText(at: number): string {
  return new Date(at).toISOString().split('T')[0]!
}

export function reminderText(reminder: Reminder, now: number, isSaved: boolean): string {
  const days = reminder.days ?? 30
  const after = `${days} ${days === 1 ? 'day' : 'days'} after each audit`
  const state = reminder.isOn === false ? 'The reminder is off.' : `The reminder is on: it comes ${after}.`
  const audit = reminder.auditAt === undefined
    ? 'No audit is recorded on this computer yet.'
    : `The last audit ran on ${dateText(reminder.auditAt)} (UTC).`
  const next = reminder.isOn === false
    ? `To turn it on again, ${after}: /agent-keepalive reminder on`
    : isDue(reminder, now)
      ? 'A reminder is due now: it shows when a session starts, at most once a day.'
      : `The next reminder is due on ${dateText(reminder.auditAt! + days * DAY)} (UTC).`
  return `${isSaved ? 'Saved. ' : ''}${state} ${audit} ${next}`
}

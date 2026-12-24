// the wiring of the reminder to run `/agent-keepalive optimize`: it shows the
// pop-up as a session starts, answers `/agent-keepalive reminder`, and keeps the
// date of the last audit. the core (./core/reminder) has the rules and the
// texts. docs/design.md, "The reminder", is the specification.
//
// the failure of an engine call is caught where the call is made, and its words
// go nowhere. none of the reminder's functions throws or rejects. every function
// that takes `$` is declared at the top of this module, as in ./register.
import type { CommandRunInput, CommandRunResult, EngineInterface } from 'claude-code'
import {
  POPUP,
  REMINDER_KEY,
  REMINDER_TEXTS,
  atStart,
  auditedAt,
  changedBy,
  formOf,
  reminderOf,
  reminderText,
} from './core/reminder'
import type { Reminder } from './core/reminder'

// -- calls of an engine that the plugin does not know. all three parts use these --

/** runs a call so that one that is not there rejects, as one that fails does: a `.catch` then sees both */
export const attempt = async <T>(call: () => T | Promise<T>): Promise<T> => call()

/** the time now. rejects when the clock is not there, fails or answers no number */
export async function timeNow($: EngineInterface): Promise<number> {
  const now: unknown = await $.clock.now()
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new Error('the clock answers no time')
  return now
}

/** the plugin's data folder. undefined when the hooks' environment cannot be read or names none */
export async function dataFolder($: EngineInterface): Promise<string | undefined> {
  const read = async () => (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  const data: unknown = await read().catch(() => undefined)
  return typeof data === 'string' && data !== '' ? data : undefined
}

// -- the reminder --

/** how often a change is tried while other sessions write */
const TRIES = 3

/** what the store holds, with its version. null when it cannot be read */
async function held($: EngineInterface): Promise<{ value: unknown; version: number } | null> {
  try {
    const answer: unknown = await $.store.get(REMINDER_KEY, { isVersioned: true })
    if (answer === null || typeof answer !== 'object') return null
    const { value, version } = answer as { value?: unknown; version?: unknown }
    return typeof version === 'number' ? { value, version } : null
  } catch {
    return null
  }
}

/** writes only over the version that was read: whether it landed. null when the store fails */
async function hasLanded($: EngineInterface, value: Reminder, version: number): Promise<boolean | null> {
  try {
    const answer = await $.store.set(REMINDER_KEY, value, { ifVersion: version })
    return answer?.isSet === true
  } catch {
    return null
  }
}

/** reads, changes and writes, again when another session's write came between. null when nothing was saved */
async function changed($: EngineInterface, now: number, change: (reminder: Reminder) => Reminder): Promise<Reminder | null> {
  for (let tries = 0; tries < TRIES; tries += 1) {
    const stored = await held($)
    if (stored === null) return null
    const reminder = change(reminderOf(stored.value, now))
    const isLanded = await hasLanded($, reminder, stored.version)
    if (isLanded === null) return null
    if (isLanded) return reminder
  }
  return null
}

/** the pop-up as a session starts. the date is written first and once: of several sessions that start together, the
 * one whose write lands shows it */
export async function remind($: EngineInterface): Promise<void> {
  const now = await timeNow($).catch(() => null)
  const stored = now === null ? null : await held($)
  if (now === null || stored === null) return
  const { isShown, write } = atStart(stored.value, now)
  if (write === undefined || !(await hasLanded($, write, stored.version)) || !isShown) return
  try {
    await $.ui.toast(POPUP.text, { timeoutMs: POPUP.timeoutMs })
  } catch {
    // lost for this day: the date is written, so that none shows twice.
  }
}

/** the answer to `/agent-keepalive reminder`, for the person alone. null when it is another command */
export async function reminderAnswer($: EngineInterface, e: CommandRunInput): Promise<CommandRunResult | null> {
  const form = formOf(e.command, e.args)
  if (form === null) return null
  const answer = (text: string): CommandRunResult => ({ text, isTextDisplayOnly: true })
  if (form.to === 'forms') return answer(REMINDER_TEXTS.FORMS)
  const now = await timeNow($).catch(() => null)
  if (form.to === 'say') {
    const stored = now === null ? null : await held($)
    if (now === null || stored === null) return answer(REMINDER_TEXTS.NOT_READ)
    return answer(reminderText(reminderOf(stored.value, now), now, false))
  }
  const saved = now === null ? null : await changed($, now, (reminder) => changedBy(reminder, form))
  return answer(now === null || saved === null ? REMINDER_TEXTS.NOT_SAVED : reminderText(saved, now, true))
}

/** writes the date of an audit. a failure is silent: the reminder then comes again */
export async function auditDone($: EngineInterface): Promise<void> {
  const now = await timeNow($).catch(() => null)
  if (now !== null) await changed($, now, (reminder) => auditedAt(reminder, now))
}

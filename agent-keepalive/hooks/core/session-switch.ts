// the words and the answers of `/agent-keepalive off` and `on`: pure. no `$`,
// no clock, no I/O. docs/design.md, "The switch for a session", is the
// specification, and "The interface of the switch" there lists the exports.
import { COMMANDS } from './optimize'

export const SWITCH_TEXTS = {
  OFF: 'Pings are off for this session. A ping already sent may finish. To turn them on: /agent-keepalive on',
  ALREADY_OFF: 'Pings are already off for this session. A ping already sent may finish. To turn them on: /agent-keepalive on',
  ON: 'Pings are on for this session, for helpers whose cache can still be kept warm.',
  ALREADY_ON: 'Pings are already on for this session, for helpers whose cache can still be kept warm.',
  OFF_NOT_SAVED: 'Pings are off now, but the choice could not be saved: a reload may turn them on. Try /agent-keepalive off again.',
  ON_NOT_SAVED: 'Pings are still off: the change was not saved. Try /agent-keepalive on again.',
  NOT_READY: 'The plugin is not ready. Nothing was changed. Try /reload-plugins.',
  FORMS:
    'Nothing was changed. The forms of this command:\n' +
    '/agent-keepalive off: stops new pings for this session\n' +
    '/agent-keepalive on: allows pings again for this session',
}

export type SwitchForm = 'off' | 'on' | 'forms'

/** null when it is not the switch's command */
export function switchFormOf(command: string, args: string): SwitchForm | null {
  if (!COMMANDS.includes(command)) return null
  const words = args.trim().split(/\s+/)
  const word = words[0]
  if (word !== 'off' && word !== 'on') return null
  return words.length === 1 ? word : 'forms'
}

/** the answer. `isOff`: what holds when it is given, which is not always what was typed */
export function switchText(to: 'off' | 'on', wasOff: boolean, isSaved: boolean, isOff = to === 'off' || !isSaved): string {
  // on, also after an `off`: a new session or a repeated session start undid it
  if (!isOff) return to === 'on' && !wasOff ? SWITCH_TEXTS.ALREADY_ON : SWITCH_TEXTS.ON
  if (!isSaved) return to === 'off' ? SWITCH_TEXTS.OFF_NOT_SAVED : SWITCH_TEXTS.ON_NOT_SAVED
  // off, also after an `on`: a later `off` overtook it
  return to === 'off' && wasOff ? SWITCH_TEXTS.ALREADY_OFF : SWITCH_TEXTS.OFF
}

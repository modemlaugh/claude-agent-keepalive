// the words of `/agent-keepalive off` and `on`, and their answers:
// docs/design.md, "The switch for a session".
import { describe, expect, test } from 'claude-code/testing'
import { SWITCH_TEXTS, switchFormOf, switchText } from '../hooks/core/session-switch'

const NAMES = ['agent-keepalive', 'agent-keepalive:agent-keepalive']

describe('the words of the switch', () => {
  test('`off` and `on`, under both names of the command, with white space around them', () => {
    for (const name of NAMES) {
      expect(['off', ' off ', '\toff\n', 'on', ' on '].map(args => switchFormOf(name, args))).toEqual(['off', 'off', 'off', 'on', 'on'])
    }
  })

  test('a word after `off` or `on` asks for the two forms', () => {
    expect(['off now', 'on 1', 'off off', 'on  off'].map(args => switchFormOf('agent-keepalive', args))).toEqual(['forms', 'forms', 'forms', 'forms'])
  })

  test('any other first word is not the switch\'s', () => {
    const others = ['', 'OFF', 'On', 'metrics', 'offline', 'once', 'optimize', 'reminder off', 'reminder on', 'status off']
    expect(others.map(args => switchFormOf('agent-keepalive', args))).toEqual(others.map(() => null))
  })

  test('another command is not the switch\'s', () => {
    expect(['compact', 'other:agent-keepalive', 'agent-keepalive-x'].map(name => switchFormOf(name, 'off'))).toEqual([null, null, null])
  })
})

describe('the answers of the switch', () => {
  test('the fixed texts', () => {
    expect(SWITCH_TEXTS).toEqual({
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
    })
  })

  test('by the word, what the switch was, and whether the write landed', () => {
    expect([
      switchText('off', false, true),
      switchText('off', true, true),
      switchText('off', false, false),
      switchText('off', true, false),
      switchText('on', true, true),
      switchText('on', false, true),
      switchText('on', true, false),
    ]).toEqual([
      SWITCH_TEXTS.OFF,
      SWITCH_TEXTS.ALREADY_OFF,
      SWITCH_TEXTS.OFF_NOT_SAVED,
      SWITCH_TEXTS.OFF_NOT_SAVED,
      SWITCH_TEXTS.ON,
      SWITCH_TEXTS.ALREADY_ON,
      SWITCH_TEXTS.ON_NOT_SAVED,
    ])
  })

  test('by what holds when the answer is given, where that is not what was typed', () => {
    expect([
      // an `off` that was undone
      switchText('off', false, true, false),
      switchText('off', true, false, false),
      // an `on` that a later `off` overtook
      switchText('on', true, true, true),
      switchText('on', false, true, true),
      // an `on` whose write failed, in a session that has the pings on all the same
      switchText('on', true, false, false),
    ]).toEqual([
      SWITCH_TEXTS.ON,
      SWITCH_TEXTS.ON,
      SWITCH_TEXTS.OFF,
      SWITCH_TEXTS.OFF,
      SWITCH_TEXTS.ON,
    ])
  })
})

// docs/design.md, "The optimize command": the fixed texts and the tool's
// registration ("The tool"), the command's words, whose prompt counts ("The
// OK"), the number of days, and the folders that the environment names.
import { describe, expect, test } from 'claude-code/testing'
import {
  COMMANDS,
  COST_UNITS,
  LIST_ROWS,
  RANGE_BYTES,
  TEXTS,
  TOOL,
  daysOf,
  isOptimize,
  isPersonsPrompt,
  placesOf,
} from '../hooks/core/optimize'
import type { PlaceEnv } from '../hooks/core/optimize'

describe('The fixed values', () => {
  test('a range is 4 MiB and a cost is in fortieths', () => {
    expect([RANGE_BYTES, COST_UNITS]).toEqual([4_194_304, 40])
  })

  test('a list has 20 rows, and the command has two names', () => {
    expect([LIST_ROWS, COMMANDS]).toEqual([20, ['agent-keepalive', 'agent-keepalive:agent-keepalive']])
  })

  test('the registration of the tool is the one of the design, word for word', () => {
    expect(TOOL).toEqual({
      name: 'optimize',
      isDeferred: true,
      description:
        'The numbers for /agent-keepalive optimize, from this computer\'s session logs. Use it only as that skill says. `look` counts the session logs of the last `days` days: names, sizes and dates only, it opens none. `analyze` reads the logs of the last `look`, writes one line of numbers for each run to a file in the plugin\'s data folder, and returns the report. It is refused until the user has answered after that `look`: tell the user what will be read and what of it reaches you, ask for an OK and end your turn. `settings` says which prompt cache lifetime is in force in this session\'s folder, and what decides it.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['look', 'analyze', 'settings'], description: 'What to do.' },
          days: { type: 'integer', description: 'For look: a whole number from 1 to 365. 30 when left out.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    })
  })

  test('the fixed texts are those of the design', () => {
    expect(TEXTS).toEqual({
      SUBAGENT: 'This tool works in the main conversation only, not in a subagent.',
      BAD_ACTION: 'The action must be `look`, `analyze` or `settings`.',
      BAD_DAYS:
        'Refused: `days` must be a whole number from 1 to 365, given as a number and not as a text. Nothing was looked at. If the user\'s own number is not in the range, tell the user the range.',
      NO_COMMAND:
        'Refused, and no log was opened: the user has not typed /agent-keepalive optimize in this session, or the session was cleared since. Ask the user to type it.',
      NO_LOOK: 'Refused, and no log was opened: first call `look`, tell the user what will be read, ask for an OK and end your turn.',
      NO_ANSWER:
        'Refused, and no log was opened: the user has not answered since the last `look`. Tell the user what will be read, ask for an OK in your reply and end your turn. Call `analyze` only after a yes.',
      NO_FOLDER: 'The session logs cannot be found: none of CLAUDE_CONFIG_DIR, HOME and USERPROFILE is set.',
      STOPPED: 'Stopped before the end. There is no result.',
      FAILED: 'The plugin could not finish this. There is no result. A smaller number of days can help.',
    })
  })
})

describe('The command with the first word optimize', () => {
  const names = ['agent-keepalive', 'agent-keepalive:agent-keepalive']
  test('the first word counts, under both names, however the words are spaced', () => {
    for (const name of names)
      for (const args of ['optimize', 'optimize 90', '  optimize  ', 'optimize\t7', 'optimize\n'])
        expect(isOptimize(name, args), `${name} ${JSON.stringify(args)}`).toBe(true)
  })
  test('not the command alone, nor with another first word', () => {
    for (const name of names)
      for (const args of ['', '   ', 'help', 'Optimize', 'OPTIMIZE', 'optimized', 'optimize90', 'now optimize'])
        expect(isOptimize(name, args), `${name} ${JSON.stringify(args)}`).toBe(false)
    expect(isOptimize('agent-keepalive', 'optimize')).toBe(true)
  })
  test('not another command', () => {
    for (const name of ['compact', 'other:agent-keepalive', 'agent-keepalive-x', 'agent-keepalive:other'])
      expect(isOptimize(name, 'optimize'), name).toBe(false)
    expect(isOptimize('agent-keepalive', 'optimize')).toBe(true)
  })
})

describe('A person\'s prompt', () => {
  const persons = ['composer', 'bridge', 'slack-ping', 'sdk']
  const others = [
    'plugin',
    'task-notification',
    'scheduled-trigger',
    'peer',
    'channel',
    'peer-send-message',
    'coordinator',
    'auto-continuation',
    'unclassified',
    'projects-relay',
    'observer',
    'observer-activity',
  ]
  test('comes from the composer, a bridge, a Slack ping or the SDK', () => {
    for (const kind of persons) expect(isPersonsPrompt({ origin: { kind } }), kind).toBe(true)
  })
  test('is no command\'s own prompt', () => {
    for (const kind of persons) {
      expect(isPersonsPrompt({ origin: { kind }, command: { name: 'agent-keepalive', args: '' } }), kind).toBe(false)
      expect(isPersonsPrompt({ origin: { kind } }), kind).toBe(true)
    }
  })
  test('has no other origin, and has one', () => {
    for (const kind of [...others, undefined, 7])
      expect(isPersonsPrompt({ origin: { kind } }), String(kind)).toBe(false)
    expect(isPersonsPrompt({})).toBe(false)
    expect(isPersonsPrompt({ origin: { kind: 'composer' } })).toBe(true)
  })
})

describe('The number of days', () => {
  test('is 30 when none is given', () => {
    expect(daysOf(undefined)).toBe(30)
  })
  test('is a whole number from 1 to 365', () => {
    expect([daysOf(1), daysOf(90), daysOf(365)]).toEqual([1, 90, 365])
  })
  test('is refused outside the range, as a fraction, and as anything but a number', () => {
    for (const value of [0, 366, -1, 1.5, NaN, Infinity, 'abc', '30', null, true, [30], { days: 30 }])
      expect(daysOf(value), String(value)).toBe(null)
    expect(daysOf(30)).toBe(30)
  })
})

describe('The places that the environment names', () => {
  const env = (over: Partial<PlaceEnv> = {}): PlaceEnv => ({
    CLAUDE_CONFIG_DIR: undefined,
    HOME: undefined,
    USERPROFILE: undefined,
    TMPDIR: undefined,
    TEMP: undefined,
    TMP: undefined,
    ...over,
  })
  const fixed = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']

  test('the configuration folder is CLAUDE_CONFIG_DIR, else .claude in HOME, else in USERPROFILE', () => {
    expect(placesOf(env({ CLAUDE_CONFIG_DIR: '/c/', HOME: '/h' })).config).toBe('/c')
    expect(placesOf(env({ CLAUDE_CONFIG_DIR: '', HOME: '/h/', USERPROFILE: '/w' })).config).toBe('/h/.claude')
    expect(placesOf(env({ HOME: '', USERPROFILE: '/w' })).config).toBe('/w/.claude')
    expect(placesOf(env({ HOME: '/' })).config).toBe('/.claude')
    expect(placesOf(env({ HOME: '', USERPROFILE: '' })).config).toBe(undefined)
  })
  test('the home folder is HOME, else USERPROFILE, without a slash at the end', () => {
    expect(placesOf(env({ HOME: '/h/', USERPROFILE: '/w' })).home).toBe('/h')
    expect(placesOf(env({ HOME: '', USERPROFILE: 'C:\\Users\\u\\' })).home).toBe('C:\\Users\\u')
    expect(placesOf(env({ HOME: '/' })).home).toBe(undefined)
    expect(placesOf(env()).home).toBe(undefined)
  })
  test('the four fixed temporary folders come first, then those of TMPDIR, TEMP and TMP', () => {
    expect(placesOf(env()).temp).toEqual(fixed)
    expect(placesOf(env({ TMPDIR: '/s/a/', TEMP: 'C:\\t\\', TMP: '/s/b' })).temp).toEqual([...fixed, '/s/a', 'c:/t', '/s/b'])
  })
  test('a variable that names no absolute folder below the root adds none', () => {
    for (const value of ['', '/', '//', 'tmp', './t', 'C:\\', 'C:', '\\'])
      expect(placesOf(env({ TMPDIR: value, TEMP: value, TMP: value })).temp, JSON.stringify(value)).toEqual(fixed)
  })
})

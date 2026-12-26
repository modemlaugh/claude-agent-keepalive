// docs/design.md, "The optimize command": the texts that the tool answers
// with, "Which files" for `look`, "What is in force" for `settings`, and "The
// report" for `analyze`.
import { describe, expect, test } from 'claude-code/testing'
import { analysisOf, reportText, settingsText, lookText } from '../hooks/core/optimize'
import type { Analysis, Deciding, InForce, Kind, List, Row } from '../hooks/core/optimize'
import { Y, places, SETTINGS_PLACES } from './optimize-fixtures'

const NONE_OPENED = 'None was opened: only names, sizes and dates were looked at.'
const WHERE =
  'Where: "~/.claude/projects", the logs of all projects on this computer. The user\'s settings file: "~/.claude/settings.json".'
const ASK =
  'Use the text in the skill\'s "Ask first" to tell the user these numbers and places, what `analyze` will read, what of it reaches you, and where a change can go. Ask for an OK in your reply and end your turn. Call `analyze` only after a yes.'
const TYPE_IT =
  'The user has not typed /agent-keepalive optimize in this session, so `analyze` is refused: ask the user to type it.'
const NOTHING = 'Tell the user that there is nothing to read, and stop.'

const look = (over: Partial<Parameters<typeof lookText>[0]> = {}) =>
  lookText({ days: 30, logs: 1204, bytes: 6_200_000_000, unlisted: 0, isTyped: true, places: { ...places, config: '/home/u/.claude' }, ...over })

describe('What look answers', () => {
  test('gives the number of logs and their size, and says to ask', () => {
    expect(look()).toBe(`1,204 session logs were modified in the last 30 days, 6.2 GB in all. ${NONE_OPENED}\n${WHERE}\n${ASK}`)
  })

  test('writes a size below 1 MB, then whole megabytes, then gigabytes with one decimal, a half up', () => {
    const sizes: [number, string][] = [
      [0, 'less than 1 MB'],
      [999_999, 'less than 1 MB'],
      [1_000_000, '1 MB'],
      [1_500_000, '2 MB'],
      [118_400_000, '118 MB'],
      [999_600_000, '1000 MB'],
      [1_000_000_000, '1.0 GB'],
      [6_150_000_000, '6.2 GB'],
      [1_234_500_000_000, '1234.5 GB'],
    ]
    for (const [bytes, size] of sizes)
      expect(look({ bytes, logs: 2 }), String(bytes)).toBe(
        `2 session logs were modified in the last 30 days, ${size} in all. ${NONE_OPENED}\n${WHERE}\n${ASK}`,
      )
  })

  test('writes one of a thing in the singular', () => {
    expect(look({ logs: 1, days: 1, bytes: 5_000_000, unlisted: 1 })).toBe(
      `1 session log was modified in the last 1 day, 5 MB in all. ${NONE_OPENED}\n` +
        `1 folder could not be listed: its logs are not counted.\n${WHERE}\n${ASK}`,
    )
  })

  test('names the folders that could not be listed after the first line', () => {
    expect(look({ logs: 7, unlisted: 1200, bytes: 2_000_000 })).toBe(
      `7 session logs were modified in the last 30 days, 2 MB in all. ${NONE_OPENED}\n` +
        `1,200 folders could not be listed: their logs are not counted.\n${WHERE}\n${ASK}`,
    )
  })

  test('names the real folder of the logs and the real settings file, cleaned, with the home folder as ~', () => {
    const where = (config: string, home?: string) => look({ places: { config, ...(home ? { home } : {}), temp: [] } }).split('\n')[1]
    expect(where('/home/u/work-claude', '/home/u')).toBe(
      'Where: "~/work-claude/projects", the logs of all projects on this computer. The user\'s settings file: "~/work-claude/settings.json".',
    )
    expect(where('/srv/"c"\n', '/home/u')).toBe(
      'Where: "/srv/\'c\'?/projects", the logs of all projects on this computer. The user\'s settings file: "/srv/\'c\'?/settings.json".',
    )
    expect(where('/srv/c')).toBe(
      'Where: "/srv/c/projects", the logs of all projects on this computer. The user\'s settings file: "/srv/c/settings.json".',
    )
  })

  test('says to type the command when analyze would be refused', () => {
    expect(look({ logs: 2, bytes: 1_000_000, isTyped: false })).toBe(
      `2 session logs were modified in the last 30 days, 1 MB in all. ${NONE_OPENED}\n${WHERE}\n${TYPE_IT}`,
    )
  })

  test('with no log says that there is nothing to read, whether the command was typed or not', () => {
    for (const isTyped of [true, false]) {
      expect(look({ logs: 0, bytes: 0, isTyped })).toBe(`No session log was modified in the last 30 days.\n${NOTHING}`)
      expect(look({ logs: 0, bytes: 0, days: 1, unlisted: 2, isTyped })).toBe(
        'No session log was modified in the last 1 day.\n' +
          `2 folders could not be listed: their logs are not counted.\n${NOTHING}`,
      )
    }
  })
})

const DEFAULT_WORDS =
  "the default, which depends on how the use is billed; the lifetime in use in the report's table shows what it was"
const FILE_LINE = `The user's settings file: "~/.claude/settings.json".`
const MANAGED = 'Only whoever manages the managed settings can change it.'
const AGENT_FILE =
  "An agent's own file can decide for that agent, with cacheTtl under experimental. The plugin does not read agent files."

const force = (over: Partial<InForce> = {}): InForce => ({
  isOff: false,
  main: { level: 'default' },
  others: { level: 'default' },
  unread: [],
  ...over,
})

describe('What settings answers', () => {
  const levels: [Deciding, string, string][] = [
    [{ level: 'FORCE_PROMPT_CACHING_5M', ttl: '5m' }, 'the environment variable FORCE_PROMPT_CACHING_5M', 'the environment variable FORCE_PROMPT_CACHING_5M'],
    [{ level: 'CLAUDE_CODE_PROMPT_CACHE_TTL', ttl: '1h' }, 'the environment variable CLAUDE_CODE_PROMPT_CACHE_TTL', 'the environment variable CLAUDE_CODE_PROMPT_CACHE_TTL'],
    [{ level: 'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL', ttl: '1h' }, 'the environment variable CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL', 'the environment variable CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL'],
    [{ level: 'flag', ttl: '5m' }, 'promptCacheTtl in the settings given with --settings', 'subagentPromptCacheTtl in the settings given with --settings'],
    [{ level: 'local', ttl: '1h' }, "promptCacheTtl in the project's local settings file", "subagentPromptCacheTtl in the project's local settings file"],
    [{ level: 'project', ttl: '5m' }, "promptCacheTtl in the project's settings file", "subagentPromptCacheTtl in the project's settings file"],
    [{ level: 'user', ttl: '1h' }, "promptCacheTtl in the user's settings file", "subagentPromptCacheTtl in the user's settings file"],
    [{ level: 'ENABLE_PROMPT_CACHING_1H', ttl: '1h' }, 'the environment variable ENABLE_PROMPT_CACHING_1H', 'the environment variable ENABLE_PROMPT_CACHING_1H'],
  ]

  test('names each level, for both lifetimes', () => {
    for (const [deciding, main, others] of levels)
      expect(settingsText(force({ main: deciding, others: deciding }), places), deciding.level).toBe(
        `Main conversation, headless runs too: ${deciding.ttl}, from ${main}.\n` +
          `Everything else, helpers too: ${deciding.ttl}, from ${others}.\n` +
          `${deciding.level === 'ENABLE_PROMPT_CACHING_1H' ? `${AGENT_FILE}\n` : ''}${FILE_LINE}\n${SETTINGS_PLACES}`,
      )
  })

  test('says for the default that it depends on the billing', () => {
    expect(settingsText(force({ main: { level: 'user', ttl: '1h' } }), places)).toBe(
      ("Main conversation, headless runs too: 1h, from promptCacheTtl in the user's settings file.\n" +
        `Everything else, helpers too: ${DEFAULT_WORDS}.\n${AGENT_FILE}\n${FILE_LINE}`) + `\n${SETTINGS_PLACES}`,
    )
  })

  test('says who can change a managed setting, after the lifetime that it decides', () => {
    const policy: Deciding = { level: 'policy', ttl: '5m' }
    expect(settingsText(force({ main: policy, others: policy }), places)).toBe(
      (`Main conversation, headless runs too: 5m, from promptCacheTtl in the managed settings. ${MANAGED}\n` +
        `Everything else, helpers too: 5m, from subagentPromptCacheTtl in the managed settings. ${MANAGED}\n${FILE_LINE}`) + `\n${SETTINGS_PLACES}`,
    )
  })

  test('says that caching is off before the other lines', () => {
    expect(settingsText(force({ isOff: true }), places)).toBe(
      ('Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.\n' +
        `Main conversation, headless runs too: ${DEFAULT_WORDS}.\nEverything else, helpers too: ${DEFAULT_WORDS}.\n${AGENT_FILE}\n${FILE_LINE}`) + `\n${SETTINGS_PLACES}`,
    )
  })

  test('names the reads that failed before the places', () => {
    const unread = force({
      unread: ['FORCE_PROMPT_CACHING_5M', 'policy', 'flag', 'local', 'project', 'user', 'DISABLE_PROMPT_CACHING'],
    })
    expect(settingsText(unread, places).split('\n').at(-2)).toBe(
      'Could not be read, and counted as not set: the environment variable FORCE_PROMPT_CACHING_5M, ' +
        'the managed settings, the settings given with --settings, the project\'s local settings file, ' +
        "the project's settings file, the user's settings file, the environment variable DISABLE_PROMPT_CACHING.",
    )
  })

  test('leaves out the line of the file when there is no configuration folder', () => {
    expect(settingsText(force({ unread: ['policy', 'project'] }), { temp: [] })).toBe(
      (`Main conversation, headless runs too: ${DEFAULT_WORDS}.\nEverything else, helpers too: ${DEFAULT_WORDS}.\n${AGENT_FILE}\n` +
        "Could not be read, and counted as not set: the managed settings, the project's settings file.") + `\n${SETTINGS_PLACES}`,
    )
  })

  test('holds a managed level, caching off and failed reads together, with no line of the file', () => {
    const all = force({ isOff: true, main: { level: 'policy', ttl: '1h' }, unread: ['policy', 'project'] })
    expect(settingsText(all, { temp: [] })).toBe(
      ('Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.\n' +
        `Main conversation, headless runs too: 1h, from promptCacheTtl in the managed settings. ${MANAGED}\n` +
        `Everything else, helpers too: ${DEFAULT_WORDS}.\n${AGENT_FILE}\n` +
        "Could not be read, and counted as not set: the managed settings, the project's settings file.") + `\n${SETTINGS_PLACES}`,
    )
  })

  test('says when an agent\'s own file can decide', () => {
    const all: Deciding[] = [...levels.map(([deciding]) => deciding), { level: 'policy', ttl: '1h' }, { level: 'default' }]
    expect(all.length).toBe(10)
    for (const others of all)
      for (const main of all) {
        const lines = settingsText(force({ main, others }), places).split('\n')
        const at = lines.findIndex((line) => line.startsWith('Everything else'))
        const can = others.level === 'ENABLE_PROMPT_CACHING_1H' || others.level === 'default'
        expect([lines[at + 1] === AGENT_FILE, lines.filter((line) => line === AGENT_FILE).length], `${main.level} ${others.level}`).toEqual(
          [can, can ? 1 : 0],
        )
      }
  })

  test('writes the file\'s path cleaned and whole, also in a temporary folder', () => {
    const last = (config: string) => settingsText(force(), { ...places, config }).split('\n').at(-2)
    const long = `/tmp/${'c'.repeat(300)}`
    expect(last(long)).toBe(`The user's settings file: "${long}/settings.json".`)
    expect(last('/home/u/a\nb"c')).toBe(`The user's settings file: "~/a?b'c/settings.json".`)
  })
})

// costs in fortieths: 40,000,000 are one million weighted tokens
const M = 40_000_000

/** a row by its cells: the runs on each lifetime, days, requests, waits, lost waits, lost tokens, and the costs in
 * millions: as it was, at five minutes, at one hour and, for helpers, with pings */
function row(
  kind: Kind,
  [short, hour, days, requests, waits, lostWaits, lostTokens]: number[],
  [now, five, one, pings]: number[],
  over: Partial<Row> = {},
): Row {
  return {
    kind,
    runs: { '5m': short!, '1h': hour! },
    days: days!,
    requests: requests!,
    waits: waits!,
    lostWaits: lostWaits!,
    lostTokens: lostTokens!,
    now: Math.round(now! * M),
    at: {
      '5m': Math.round(five! * M),
      '1h': Math.round(one! * M),
      ...(pings === undefined ? {} : { pings: Math.round(pings * M) }),
    },
    ...over,
  }
}

const known = (name: string, readPrice: number) => ({ name, readPrice, isAssumed: false })
const list = (...rows: Row[]): List => ({ rows, rest: { rows: 0, cost: 0 } })

/** what the logs count as lost when the report writes `<0.1M` */
const LITTLE = 50_000

const MAIN = row('main', [36, 4, 25, 5210, 310, 96, 48_200_000], [351.4, 362, 246])
const HEADLESS_5M = row('headless-5m', [64, 0, 29, 1920, 18, 15, 1_400_000], [32, 32, 38.4])
const HEADLESS_1H = row('headless-1h', [0, 20, 10, 240, 2, 0, 0], [5, 3.4, 5])
const HELPERS = row('helpers', [210, 0, 22, 6300, 140, 9, LITTLE], [88, 101.1, 96.2, 88])

const OPUS = known('"claude-opus-5-6"', 0.05)
const SONNET = known('"claude-sonnet-5-6"', 0.05)
const MODELS = list(
  row('main', [34, 4, 24, 4900, 296, 92, 46_900_000], [338, 348.2, 236], OPUS),
  row('helpers', [150, 0, 21, 4500, 120, 7, LITTLE], [70.4, 82.1, 76.8, 70.4], OPUS),
  row('headless-5m', [64, 0, 29, 1920, 18, 15, 1_400_000], [32, 32, 38.4], SONNET),
  row('helpers', [60, 0, 9, 1800, 20, 2, LITTLE], [17.6, 19, 19.4, 17.6], SONNET),
  row('main', [5, 0, 4, 310, 14, 4, 1_300_000], [13.4, 13.8, 10], known('"claude-fable-5-2"', 0.025)),
  row('headless-1h', [0, 20, 10, 240, 2, 0, 0], [5, 3.4, 5], { name: '"claude-example-9"', readPrice: 0.1, isAssumed: true }),
)
const TYPES = list(
  row('helpers', [120, 0, 20, 3700, 90, 3, LITTLE], [52.8, 63, 57.5, 52.8], { name: '"general-purpose"' }),
  row('helpers', [84, 0, 15, 2500, 48, 5, LITTLE], [34, 36.8, 37.2, 34], { name: '"code-reviewer"' }),
  row('helpers', [6, 0, 1, 100, 2, 1, LITTLE], [1.2, 1.3, 1.5, 1.2], { name: 'unknown' }),
)
const APP = { name: '"~/work/app"' }
const NIGHTLY = { name: '"~/work/nightly"' }
const FOLDERS = list(
  row('main', [32, 4, 23, 5000, 300, 93, 47_000_000], [340, 350.1, 236.5], APP),
  row('helpers', [210, 0, 22, 6300, 140, 9, LITTLE], [88, 101.1, 96.2, 88], APP),
  row('headless-5m', [30, 0, 28, 900, 15, 14, 1_300_000], [17.5, 17.5, 16.9], NIGHTLY),
  row('headless-5m', [34, 0, 2, 1020, 3, 1, 100_000], [14.5, 14.5, 21.5], { name: 'temporary folders' }),
  row('main', [4, 0, 3, 210, 10, 3, 1_200_000], [11.4, 11.9, 9.5], { name: '"~/notes"' }),
  row('headless-1h', [0, 20, 10, 240, 2, 0, 0], [5, 3.4, 5], NIGHTLY),
)
const ANALYSIS: Analysis = {
  runs: 334,
  kinds: [MAIN, HEADLESS_5M, HEADLESS_1H, HELPERS],
  models: MODELS,
  types: TYPES,
  folders: FOLDERS,
}

/** an analysis with one row of the kinds and nothing in the lists */
const only = (kind: Row): Analysis => ({ runs: 1, kinds: [kind], models: list(), types: list(), folders: list() })

const FILE = '/home/u/.claude/plugins/data/agent-keepalive/audit.jsonl'

type Report = Parameters<typeof reportText>[0]
const report = (over: Partial<Report> = {}) =>
  reportText({
    days: 30,
    since: Date.parse('2026-11-22T12:00:00.000Z'),
    until: Date.parse('2026-12-22T12:00:00.000Z'),
    logs: 1204,
    unread: { logs: 1, folders: 0, rows: 3 },
    neverWrote: 7,
    analysis: ANALYSIS,
    files: [FILE],
    force: force(),
    places,
    ...over,
  })

/** the cells of the tables' rows, the first table's first */
const rows = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1)
    .map((line) => line.slice(2, -2).split(' | '))

/** what stands under a heading, up to the next one */
const under = (text: string, heading: string) => text.split(`## ${heading}\n\n`)[1]!.split('\n\n## ')[0]!

const EXAMPLE = [
  '# Prompt cache lifetime: the last 30 days',
  '',
  'From 2026-11-22 to 2026-12-22 (UTC), 1,204 session logs. The costs are those of the cache alone, its writes and its reads, in weighted tokens (1 is one uncached input token).',
  '',
  '| Kind of runs | Lifetime in use | Runs | Requests | Waits | Lost | Written again | Days | As it was | At 5 minutes | At 1 hour | At 5 minutes with pings |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|',
  '| Main conversations | 5 minutes (36), 1 hour (4) | 40 | 5,210 | 310 | 96 | 48.2M | 25 | 351.4M | 362.0M | 246.0M | - |',
  '| Headless runs, 5 minutes | 5 minutes | 64 | 1,920 | 18 | 15 | 1.4M | 29 | 32.0M | 32.0M | 38.4M | - |',
  '| Headless runs, 1 hour | 1 hour | 20 | 240 | 2 | 0 | 0 | 10 | 5.0M | 3.4M | 5.0M | - |',
  '| Helpers | 5 minutes | 210 | 6,300 | 140 | 9 | <0.1M | 22 | 88.0M | 101.1M | 96.2M | 88.0M |',
  '',
  'A wait is 5 minutes or more between two requests of one run. It is lost when the cache was gone after it. 7 runs never wrote to the cache and are in no row.',
  '',
  'Days are the different calendar days (UTC) on which there were requests. "As it was" is each run at its own lifetime. "At 5 minutes" is without pings, for helpers too. "With pings" is an estimate of this plugin\'s pings, one for each 270 seconds of a wait. A helper\'s wait on 5 minutes that was not lost was kept by pings, and "As it was" counts them.',
  '',
  '## By model',
  '',
  'For every model a 5-minute write is 1.25 and a 1-hour write 2. A read price is "assumed" when the plugin does not know the model. A run with two models is in the row of each.',
  '',
  '| Kind of runs | Model | Read price | Lifetime in use | Runs | Requests | Waits | Lost | Written again | Days | As it was | At 5 minutes | At 1 hour | At 5 minutes with pings |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  '| Main conversations | "claude-opus-5-6" | 0.05 | 5 minutes (34), 1 hour (4) | 38 | 4,900 | 296 | 92 | 46.9M | 24 | 338.0M | 348.2M | 236.0M | - |',
  '| Helpers | "claude-opus-5-6" | 0.05 | 5 minutes | 150 | 4,500 | 120 | 7 | <0.1M | 21 | 70.4M | 82.1M | 76.8M | 70.4M |',
  '| Headless runs, 5 minutes | "claude-sonnet-5-6" | 0.05 | 5 minutes | 64 | 1,920 | 18 | 15 | 1.4M | 29 | 32.0M | 32.0M | 38.4M | - |',
  '| Helpers | "claude-sonnet-5-6" | 0.05 | 5 minutes | 60 | 1,800 | 20 | 2 | <0.1M | 9 | 17.6M | 19.0M | 19.4M | 17.6M |',
  '| Main conversations | "claude-fable-5-2" | 0.025 | 5 minutes | 5 | 310 | 14 | 4 | 1.3M | 4 | 13.4M | 13.8M | 10.0M | - |',
  '| Headless runs, 1 hour | "claude-example-9" | 0.1, assumed | 1 hour | 20 | 240 | 2 | 0 | 0 | 10 | 5.0M | 3.4M | 5.0M | - |',
  '',
  '## By agent type',
  '',
  '| Kind of runs | Agent type | Lifetime in use | Runs | Requests | Waits | Lost | Written again | Days | As it was | At 5 minutes | At 1 hour | At 5 minutes with pings |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  '| Helpers | "general-purpose" | 5 minutes | 120 | 3,700 | 90 | 3 | <0.1M | 20 | 52.8M | 63.0M | 57.5M | 52.8M |',
  '| Helpers | "code-reviewer" | 5 minutes | 84 | 2,500 | 48 | 5 | <0.1M | 15 | 34.0M | 36.8M | 37.2M | 34.0M |',
  '| Helpers | unknown | 5 minutes | 6 | 100 | 2 | 1 | <0.1M | 1 | 1.2M | 1.3M | 1.5M | 1.2M |',
  '',
  '## By project folder',
  '',
  '| Kind of runs | Folder | Lifetime in use | Runs | Requests | Waits | Lost | Written again | Days | As it was | At 5 minutes | At 1 hour | At 5 minutes with pings |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  '| Main conversations | "~/work/app" | 5 minutes (32), 1 hour (4) | 36 | 5,000 | 300 | 93 | 47.0M | 23 | 340.0M | 350.1M | 236.5M | - |',
  '| Helpers | "~/work/app" | 5 minutes | 210 | 6,300 | 140 | 9 | <0.1M | 22 | 88.0M | 101.1M | 96.2M | 88.0M |',
  '| Headless runs, 5 minutes | "~/work/nightly" | 5 minutes | 30 | 900 | 15 | 14 | 1.3M | 28 | 17.5M | 17.5M | 16.9M | - |',
  '| Headless runs, 5 minutes | temporary folders | 5 minutes | 34 | 1,020 | 3 | 1 | 0.1M | 2 | 14.5M | 14.5M | 21.5M | - |',
  '| Main conversations | "~/notes" | 5 minutes | 4 | 210 | 10 | 3 | 1.2M | 3 | 11.4M | 11.9M | 9.5M | - |',
  '| Headless runs, 1 hour | "~/work/nightly" | 1 hour | 20 | 240 | 2 | 0 | 0 | 10 | 5.0M | 3.4M | 5.0M | - |',
  '',
  '## In force now, in this session\'s folder',
  '',
  'Main conversation, headless runs too: 1h, from promptCacheTtl in the user\'s settings file.',
  'Everything else, helpers too: the default, which depends on how the use is billed; the lifetime in use in the report\'s table shows what it was.',
  'An agent\'s own file can decide for that agent, with cacheTtl under experimental. The plugin does not read agent files.',
  'The user\'s settings file: "~/.claude/settings.json".',
  SETTINGS_PLACES,
  '',
  '## The file of numbers',
  '',
  '"~/.claude/plugins/data/agent-keepalive/audit.jsonl" has the audit in its first line, 2026-12-22T12:00:00.000Z, and then one line of JSON for each run, 334 runs. If the first line has another time, the file is of another audit: do not use it. The next audit writes over it.',
  '',
  'Its costs are in weighted tokens. To price a choice with other ratios, add up over the `models` of a run: write price * (write5m + write1h + more) + read price * (read - more + pings). At 5 minutes: more5m, no pings. At 1 hour: more1h, no pings. With pings: morePings, and pinged. A helper on 5 minutes as it was: 0, and pingedThen.',
  '',
  '## What this report cannot see',
  '',
  '- Runs that keep no log (--bare, --no-session-persistence).',
  '- Logs that Claude Code has removed (cleanupPeriodDays, 30 days by default).',
  '- Logs of other computers and of cloud sessions.',
  '- What could not be read: 1 log, 0 folders, 3 rows.',
  '- The costs are estimates in API price ratios. They change only what the lifetime changes.',
].join('\n')

describe('The report', () => {
  test('is the one of the design', () => {
    expect(report({ force: force({ main: { level: 'user', ttl: '1h' } }) })).toBe(EXAMPLE)
  })

  test('has no advice', () => {
    const lost = Y('/p/a', 1, 0, { kind: 'helper', agentType: 'reader' })
    const analysis = analysisOf([...Array.from({ length: 20 }, () => Y('/p/a')), lost], places)
    const text = report({ analysis })
    expect(rows(text).length).toBeGreaterThan(4)
    expect(text).not.toMatch(/It saves|The change|Recommend|change nothing|advice|should|better|cheap/i)
  })

  test('gives the number and the cost of the rest under a long list', () => {
    const rest = (of: List, rows: number, cost: number): List => ({ rows: of.rows, rest: { rows, cost } })
    const text = report({ analysis: { ...ANALYSIS, models: rest(MODELS, 7, 128_000_000), types: rest(TYPES, 1, 16_000_000) } })
    const lastRow = (heading: string) => under(text, heading).split('\n').filter((line) => line.startsWith('|')).at(-1)!
    expect(text).toContain(
      `${lastRow('By model')}\n\n7 more rows, which cost less, are not shown: 3.2M together.\n\n## By agent type`,
    )
    expect(text).toContain(
      `${lastRow('By agent type')}\n\n1 more row, which cost less, is not shown: 0.4M.\n\n## By project folder`,
    )
    expect(under(text, 'By project folder')).not.toContain('not shown')
    expect(report()).not.toContain('not shown')
  })

  test('keeps a bar in a name inside its cell', () => {
    const folders = list({ ...FOLDERS.rows[0]!, name: '"/p/a|b"' })
    const table = under(report({ analysis: { ...ANALYSIS, folders } }), 'By project folder').split('\n')
    const cells = (line: string) => line.split(/(?<!\\)\|/).length
    expect(table[2]).toContain(' "/p/a\\|b" ')
    expect(cells(table[2]!)).toBe(cells(table[0]!))
  })

  test('leaves out the list of agent types with no helper', () => {
    const text = report({ analysis: { ...ANALYSIS, kinds: [MAIN], types: list() } })
    expect(text).not.toContain('## By agent type')
    for (const heading of ['## By model', '## By project folder']) expect(text).toContain(heading)
  })

  test('has no table with no run, and a file of its first line alone', () => {
    const text = report({ analysis: { runs: 0, kinds: [], models: list(), types: list(), folders: list() }, neverWrote: 1 })
    expect(text).toContain(
      '(1 is one uncached input token).\n\nThere is no run in the window that wrote to the cache. ' +
        '1 run never wrote to the cache and is in no row.\n\n## In force now',
    )
    for (const words of ['|', 'A wait is', 'Days are', '## By']) expect(text).not.toContain(words)
    expect(text).toContain('for each run, 0 runs.')
  })

  test('writes costs in millions with one decimal, a half up', () => {
    const written: [number, string][] = [
      [0, '0'],
      [3_999_999, '<0.1M'],
      [4_000_000, '0.1M'],
      [5_999_999, '0.1M'],
      [6_000_000, '0.2M'],
      [103_324_000_000, '2,583.1M'],
    ]
    for (const [fortieths, text] of written) {
      const [cells] = rows(report({ analysis: only({ ...MAIN, now: fortieths, at: { '5m': fortieths, '1h': fortieths } }) }))
      expect(cells!.slice(8), String(fortieths)).toEqual([text, text, text, '-'])
    }
  })

  test('writes token sums in the same way, and whole counts with a comma', () => {
    const written: [number, string][] = [
      [0, '0'],
      [99_999, '<0.1M'],
      [100_000, '0.1M'],
      [149_999, '0.1M'],
      [150_000, '0.2M'],
      [1_234_567_890, '1,234.6M'],
    ]
    for (const [lostTokens, text] of written) {
      const kind = { ...MAIN, lostTokens, requests: 1_234_567, runs: { '5m': 1200, '1h': 1000 } }
      const [cells] = rows(report({ analysis: only(kind) }))
      expect(cells!.slice(1, 7), String(lostTokens)).toEqual([
        '5 minutes (1,200), 1 hour (1,000)',
        '2,200',
        '1,234,567',
        '310',
        '96',
        text,
      ])
    }
  })

  test('writes one of a thing in the singular', () => {
    const text = report({ days: 1, logs: 1, neverWrote: 1, unread: { logs: 1, folders: 1, rows: 1 } })
    expect(text).toContain('# Prompt cache lifetime: the last 1 day\n')
    expect(text).toContain(', 1 session log. The costs')
    expect(text).toContain('1 run never wrote to the cache and is in no row.')
    expect(text).toContain('- What could not be read: 1 log, 1 folder, 1 row.')
    const none = report({ neverWrote: 0, unread: { logs: 0, folders: 2, rows: 0 } })
    expect(none).toContain('0 runs never wrote to the cache and are in no row.')
    expect(none).toContain('- What could not be read: 0 logs, 2 folders, 0 rows.')
  })

  test('says that the file could not be written, and names none', () => {
    const text = report({ files: undefined })
    expect(under(text, 'The file of numbers')).toBe(
      'It could not be written. If one is there, it is of an earlier audit: do not use it.',
    )
    expect(text).not.toContain('audit.jsonl')
  })

  test('writes the file\'s path cleaned and whole, the time of its audit, and one run in the singular', () => {
    const long = 'd'.repeat(300)
    const text = report({
      files: [`/home/u/${long}\n/audit.jsonl`],
      until: Date.parse('2026-12-21T23:59:59.999Z'),
      analysis: { ...ANALYSIS, runs: 1 },
    })
    expect(under(text, 'The file of numbers').split('\n')[0]).toBe(
      `"~/${long}?/audit.jsonl" has the audit in its first line, 2026-12-21T23:59:59.999Z, and then one line of JSON for ` +
        'each run, 1 run. If the first line has another time, the file is of another audit: do not use it. ' +
        'The next audit writes over it.',
    )
  })

  test('has the whole answer of settings, also with caching off', () => {
    const policy: Deciding = { level: 'policy', ttl: '5m' }
    const off = force({ isOff: true, main: policy, others: policy, unread: ['flag', 'user'] })
    const text = report({ force: off })
    expect(text.split("## In force now, in this session's folder\n\n")[1]!.split('\n\n## The file')[0]).toBe(
      settingsText(off, places),
    )
    expect(rows(text)[0]![0]).toBe('Main conversations')
  })

  test('says that a read price was assumed', () => {
    const priced = (readPrice: number, isAssumed: boolean): Row => ({ ...MODELS.rows[0]!, readPrice, isAssumed })
    const models = list(priced(0.025, false), priced(0.05, false), priced(0.1, true))
    const table = under(report({ analysis: { ...ANALYSIS, models } }), 'By model').split('\n\n').at(-1)!
    expect(rows(table).map((cells) => cells[2])).toEqual(['0.025', '0.05', '0.1, assumed'])
  })
})

test('two and three parts are all named, in order, in the words of the design', () => {
  const part = (n: number) => `/home/u/d/audit${n === 1 ? '' : `-${n}`}.jsonl`
  const first = (files: string[]) =>
    under(report({ files, analysis: { ...ANALYSIS, runs: 20_000 } }), 'The file of numbers').split('\n')[0]
  const rest =
    ' have the audit in the first line of each, 2026-12-22T12:00:00.000Z, and then one line of JSON for each run, 20,000 runs in all. ' +
    'If the first line of one has another time, it is of another audit: do not use it. The next audit writes over them.'
  expect(first([part(1), part(2)])).toBe(`"~/d/audit.jsonl" and "~/d/audit-2.jsonl"${rest}`)
  expect(first([part(1), part(2), part(3)])).toBe(`"~/d/audit.jsonl", "~/d/audit-2.jsonl" and "~/d/audit-3.jsonl"${rest}`)
})

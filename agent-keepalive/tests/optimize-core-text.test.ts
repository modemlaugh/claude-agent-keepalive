// docs/design.md, "The optimize command": the texts that the tool answers
// with, "Which files" for `look`, "What is in force" for `settings`, and "The
// report" for `analyze`.
import { describe, expect, test } from 'claude-code/testing'
import { adviceOf, reportText, settingsText, lookText } from '../hooks/core/optimize'
import type { Advice, Analysis, Deciding, Group, InForce } from '../hooks/core/optimize'
import { K, U, places } from './optimize-fixtures'

const NONE_OPENED = 'None was opened: only names, sizes and dates were looked at.'
const ASK =
  'Tell the user these numbers, what `analyze` will read and what of it reaches you. Ask for an OK in your reply and end your turn. Call `analyze` only after a yes.'
const TYPE_IT =
  'The user has not typed /agent-keepalive optimize in this session, so `analyze` is refused: ask the user to type it.'
const NOTHING = 'Tell the user that there is nothing to read, and stop.'

const look = (over: Partial<Parameters<typeof lookText>[0]> = {}) =>
  lookText({ days: 30, logs: 1204, bytes: 6_200_000_000, unlisted: 0, isTyped: true, ...over })

describe('What look answers', () => {
  test('gives the number of logs and their size, and says to ask', () => {
    expect(look()).toBe(`1,204 session logs were modified in the last 30 days, 6.2 GB in all. ${NONE_OPENED}\n${ASK}`)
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
        `2 session logs were modified in the last 30 days, ${size} in all. ${NONE_OPENED}\n${ASK}`,
      )
  })

  test('writes one of a thing in the singular', () => {
    expect(look({ logs: 1, days: 1, bytes: 5_000_000, unlisted: 1 })).toBe(
      `1 session log was modified in the last 1 day, 5 MB in all. ${NONE_OPENED}\n` +
        `1 folder could not be listed: its logs are not counted.\n${ASK}`,
    )
  })

  test('names the folders that could not be listed between the two lines', () => {
    expect(look({ logs: 7, unlisted: 1200, bytes: 2_000_000 })).toBe(
      `7 session logs were modified in the last 30 days, 2 MB in all. ${NONE_OPENED}\n` +
        `1,200 folders could not be listed: their logs are not counted.\n${ASK}`,
    )
  })

  test('says to type the command when analyze would be refused', () => {
    expect(look({ logs: 2, bytes: 1_000_000, isTyped: false })).toBe(
      `2 session logs were modified in the last 30 days, 1 MB in all. ${NONE_OPENED}\n${TYPE_IT}`,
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
        `Main conversation: ${deciding.ttl}, from ${main}.\n` +
          `Everything else, helpers too: ${deciding.ttl}, from ${others}.\n${FILE_LINE}`,
      )
  })

  test('says for the default that it depends on the billing', () => {
    expect(settingsText(force({ main: { level: 'user', ttl: '1h' } }), places)).toBe(
      "Main conversation: 1h, from promptCacheTtl in the user's settings file.\n" +
        `Everything else, helpers too: ${DEFAULT_WORDS}.\n${FILE_LINE}`,
    )
  })

  test('says who can change a managed setting, after the lifetime that it decides', () => {
    const policy: Deciding = { level: 'policy', ttl: '5m' }
    expect(settingsText(force({ main: policy, others: policy }), places)).toBe(
      `Main conversation: 5m, from promptCacheTtl in the managed settings. ${MANAGED}\n` +
        `Everything else, helpers too: 5m, from subagentPromptCacheTtl in the managed settings. ${MANAGED}\n${FILE_LINE}`,
    )
  })

  test('says that caching is off before the other lines', () => {
    expect(settingsText(force({ isOff: true }), places)).toBe(
      'Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.\n' +
        `Main conversation: ${DEFAULT_WORDS}.\nEverything else, helpers too: ${DEFAULT_WORDS}.\n${FILE_LINE}`,
    )
  })

  test('names the reads that failed in the last line', () => {
    const unread = force({
      unread: ['FORCE_PROMPT_CACHING_5M', 'policy', 'flag', 'local', 'project', 'user', 'DISABLE_PROMPT_CACHING'],
    })
    expect(settingsText(unread, places).split('\n').at(-1)).toBe(
      'Could not be read, and counted as not set: the environment variable FORCE_PROMPT_CACHING_5M, ' +
        'the managed settings, the settings given with --settings, the project\'s local settings file, ' +
        "the project's settings file, the user's settings file, the environment variable DISABLE_PROMPT_CACHING.",
    )
  })

  test('leaves out the line of the file when there is no configuration folder', () => {
    expect(settingsText(force({ unread: ['policy', 'project'] }), { temp: [] })).toBe(
      `Main conversation: ${DEFAULT_WORDS}.\nEverything else, helpers too: ${DEFAULT_WORDS}.\n` +
        "Could not be read, and counted as not set: the managed settings, the project's settings file.",
    )
  })

  test('holds a managed level, caching off and failed reads together, with no line of the file', () => {
    const all = force({ isOff: true, main: { level: 'policy', ttl: '1h' }, unread: ['policy', 'project'] })
    expect(settingsText(all, { temp: [] })).toBe(
      'Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.\n' +
        `Main conversation: 1h, from promptCacheTtl in the managed settings. ${MANAGED}\n` +
        `Everything else, helpers too: ${DEFAULT_WORDS}.\n` +
        "Could not be read, and counted as not set: the managed settings, the project's settings file.",
    )
  })

  test('writes the file\'s path cleaned and whole, also in a temporary folder', () => {
    const last = (config: string) => settingsText(force(), { ...places, config }).split('\n').at(-1)
    const long = `/tmp/${'c'.repeat(300)}`
    expect(last(long)).toBe(`The user's settings file: "${long}/settings.json".`)
    expect(last('/home/u/a\nb"c')).toBe(`The user's settings file: "~/a?b'c/settings.json".`)
  })
})

// costs in fortieths: 40,000,000 are one million weighted tokens
const M = 40_000_000

const advice = (over: Partial<Advice> = {}): Advice => ({
  verdict: 'change',
  to: '1h',
  cost: 0,
  saving: 0,
  exceptions: [],
  ...over,
})

const MAIN: Group = {
  name: 'main',
  runs: { '5m': 36, '1h': 4 },
  requests: 5210,
  waits: 310,
  lostWaits: 96,
  lostTokens: 48_200_000,
  now: 351.4 * M,
  at: { '5m': 362 * M, '1h': 246 * M },
  advice: advice({ cost: 246 * M, saving: 105.4 * M }),
}
const HEADLESS_5M: Group = {
  name: 'headless-5m',
  runs: { '5m': 64, '1h': 0 },
  requests: 1920,
  waits: 18,
  lostWaits: 15,
  lostTokens: 1_400_000,
  now: 32 * M,
  at: { '5m': 32 * M, '1h': 38.4 * M },
  advice: advice({
    to: '5m',
    cost: 28 * M,
    saving: 4 * M,
    exceptions: [
      { folder: '"~/work/nightly"', saving: 3.1 * M },
      { folder: 'temporary folders', saving: 0.9 * M },
    ],
  }),
}
const HEADLESS_1H: Group = {
  name: 'headless-1h',
  runs: { '5m': 0, '1h': 20 },
  requests: 240,
  waits: 2,
  lostWaits: 0,
  lostTokens: 0,
  now: 5 * M,
  at: { '5m': 3.4 * M, '1h': 5 * M },
  advice: advice({ to: '5m', cost: 3.4 * M, saving: 1.6 * M }),
}
const HELPERS: Group = {
  name: 'helpers',
  runs: { '5m': 210, '1h': 0 },
  requests: 6300,
  waits: 140,
  lostWaits: 9,
  lostTokens: 50_000,
  now: 88 * M,
  at: { '1h': 96.2 * M, pings: 88 * M },
  advice: advice({ verdict: 'cheapest', to: '5m', cost: 88 * M }),
}
const ANALYSIS: Analysis = {
  groups: [MAIN, HEADLESS_5M, HEADLESS_1H, HELPERS],
  headless: { now: 37 * M, then: 43.4 * M },
}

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
    force: force(),
    places,
    ...over,
  })

/** the report's recommendations, as lines */
const recommendations = (text: string) =>
  text.split('## Recommendations\n\n')[1]!.split('\n\n## What this report cannot see')[0]!.split('\n')
const only = (...groups: Group[]) => recommendations(report({ analysis: { groups } }))
/** the cells of the table's rows */
const rows = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1)
    .map((line) => line.slice(2, -2).split(' | '))

const EXAMPLE = [
  '# Prompt cache lifetime: the last 30 days',
  '',
  'From 2026-11-22 to 2026-12-22 (UTC), 1,204 session logs. The costs are those of the cache alone, its writes and its reads, in weighted tokens (1 is one uncached input token).',
  '',
  '| Kind of runs | Lifetime in use | Runs | Requests | Waits | Lost | Written again | Cost now | At 5 minutes | At 1 hour | At 5 minutes with pings |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  '| Main conversations | 5 minutes (36), 1 hour (4) | 40 | 5,210 | 310 | 96 | 48.2M | 351.4M | 362.0M | 246.0M | - |',
  '| Headless runs, 5 minutes | 5 minutes | 64 | 1,920 | 18 | 15 | 1.4M | 32.0M | 32.0M | 38.4M | - |',
  '| Headless runs, 1 hour | 1 hour | 20 | 240 | 2 | 0 | 0 | 5.0M | 3.4M | 5.0M | - |',
  '| Helpers | 5 minutes | 210 | 6,300 | 140 | 9 | <0.1M | 88.0M | - | 96.2M | 88.0M |',
  '',
  'A wait is 5 minutes or more between two requests of one run. It is lost when the cache was gone after it. 7 runs never wrote to the cache and are in no row.',
  '',
  '## Recommendations',
  '',
  '- Main conversations: 1 hour. It saves about 105.4M (29.9%).',
  '  In force now: the default, which depends on how the use is billed; the lifetime in use in the report\'s table shows what it was.',
  '  The change: "promptCacheTtl": "1h" in the user\'s settings file, "~/.claude/settings.json".',
  '  This setting covers headless runs too, where they read the user\'s settings: the cost of all of them would go from 37.0M to 43.4M.',
  '- Headless runs, 5 minutes: 5 minutes, and 1 hour in the folders below. It saves about 4.0M (12.5%).',
  '  1 hour in "~/work/nightly": saves about 3.1M.',
  '  1 hour in temporary folders: saves about 0.9M.',
  '  The change: CLAUDE_CODE_PROMPT_CACHE_TTL=1h in what starts the runs in these folders. The user\'s settings do not reach a run with --bare, or with --setting-sources that leaves the user\'s out.',
  '- Headless runs, 1 hour: 5 minutes. It saves about 1.6M (32.0%).',
  '  The change: CLAUDE_CODE_PROMPT_CACHE_TTL=5m in what starts the runs. The user\'s settings do not reach a run with --bare, or with --setting-sources that leaves the user\'s out.',
  '- Helpers: change nothing. No other choice costs less.',
  '',
  '## What this report cannot see',
  '',
  '- Runs that keep no log (--bare, --no-session-persistence).',
  '- Logs that Claude Code has removed (cleanupPeriodDays, 30 days by default).',
  '- Logs of other computers and of cloud sessions.',
  '- What could not be read: 1 log, 0 folders, 3 rows.',
  '- The costs are estimates in API price ratios. They change only what the lifetime changes.',
].join('\n')

const NONE_MAIN = '- Main conversations: no run in the window.'
const NONE_HEADLESS = '- Headless runs: no run in the window.'
const NONE_HELPERS = '- Helpers: no run in the window.'
const SET = 'CLAUDE_CODE_PROMPT_CACHE_TTL'
const OUT = "The user's settings do not reach a run with --bare, or with --setting-sources that leaves the user's out."
const NOTE =
  '  This setting covers headless runs too, where they read the user\'s settings: the cost of all of them would go from 37.0M to 43.4M.'
const NO_EFFECT =
  "  No change is offered: a change of the user's settings file has no effect, because something above it decides."
const IN_FORCE = (value: string) => `  No change is needed: ${value} is in force already. The window still holds older runs.`

describe('The report', () => {
  test('is the one of the design', () => {
    expect(report()).toBe(EXAMPLE)
  })

  test('does not offer a change that is in force already', () => {
    const text = report({ force: force({ main: { level: 'user', ttl: '1h' } }) })
    expect(recommendations(text).slice(0, 4)).toEqual([
      '- Main conversations: 1 hour. It saves about 105.4M (29.9%).',
      "  In force now: 1h, from promptCacheTtl in the user's settings file.",
      IN_FORCE('1h'),
      NOTE,
    ])
    expect(text).not.toContain('"promptCacheTtl": "1h"')
  })

  test('does not offer a change that would have no effect', () => {
    for (const [level, where, line] of [
      ['project', "promptCacheTtl in the project's settings file", NO_EFFECT],
      ['policy', 'promptCacheTtl in the managed settings', `${NO_EFFECT} ${MANAGED}`],
    ] as const) {
      const text = report({ force: force({ main: { level, ttl: '5m' } }) })
      expect(recommendations(text).slice(1, 3), level).toEqual([`  In force now: 5m, from ${where}.`, line])
      expect(text, level).not.toContain('The change: "promptCacheTtl"')
    }
  })

  test('holds the same for helpers, with their own level', () => {
    const helpers: Group = { ...HELPERS, advice: advice({ saving: 8.8 * M }) }
    const under = (others: Deciding) => recommendations(report({ analysis: { groups: [helpers] }, force: force({ others }) })).slice(2)
    const covers = '  This setting covers every request outside the main conversation. With 1 hour the pings stop by themselves.'
    expect(under({ level: 'user', ttl: '1h' })).toEqual([
      '- Helpers: 1 hour. It saves about 8.8M (10.0%).',
      "  In force now: 1h, from subagentPromptCacheTtl in the user's settings file.",
      IN_FORCE('1h'),
      covers,
    ])
    expect(under({ level: 'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL', ttl: '5m' })).toEqual([
      '- Helpers: 1 hour. It saves about 8.8M (10.0%).',
      '  In force now: 5m, from the environment variable CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL.',
      NO_EFFECT,
      covers,
    ])
    expect(under({ level: 'default' })).toEqual([
      '- Helpers: 1 hour. It saves about 8.8M (10.0%).',
      `  In force now: ${DEFAULT_WORDS}.`,
      `  The change: "subagentPromptCacheTtl": "1h" in the user's settings file, "~/.claude/settings.json".`,
      covers,
    ])
  })

  test('gives no advice with caching off, and keeps the table', () => {
    const text = report({ force: force({ isOff: true }) })
    expect(recommendations(text)).toEqual([
      'Prompt caching is off (the environment variable DISABLE_PROMPT_CACHING is set), so there is no advice.',
    ])
    for (const words of ['It saves about', 'The change:', 'In force now']) expect(text).not.toContain(words)
    expect(rows(text).length).toBe(4)
  })

  test('says for each verdict why nothing changes', () => {
    const verdicts = (verdict: Advice['verdict'], saving: number) =>
      only({ ...MAIN, now: 275 * M, advice: advice({ verdict, saving }) })[0]
    expect(verdicts('cheapest', 0)).toBe('- Main conversations: change nothing. No other choice costs less.')
    expect(verdicts('cheapest', -5 * M)).toBe('- Main conversations: change nothing. No other choice costs less.')
    expect(verdicts('small', 1.1 * M)).toBe(
      '- Main conversations: change nothing. The best change would save about 1.1M (0.4%), less than 5%.',
    )
    expect(verdicts('tie', 0)).toBe('- Main conversations: change nothing. The two choices cost the same.')
  })

  test('names no amount for a group that costs less now than under either single lifetime', () => {
    // a run on each lifetime, each the cheaper for it: the cost now is below that of both choices
    const analysis = adviceOf([U('/p/a'), K('/p/a')], places)
    expect(recommendations(report({ analysis }))[0]).toBe('- Main conversations: change nothing. No other choice costs less.')
  })

  test('writes a line for each kind with no run, and one for both headless groups', () => {
    expect(only({ ...MAIN, advice: advice({ verdict: 'tie' }) })).toEqual([
      '- Main conversations: change nothing. The two choices cost the same.',
      NONE_HEADLESS,
      NONE_HELPERS,
    ])
    expect(only({ ...HEADLESS_1H, advice: advice({ verdict: 'tie' }) })).toEqual([
      NONE_MAIN,
      '- Headless runs, 1 hour: change nothing. The two choices cost the same.',
      NONE_HELPERS,
    ])
  })

  test('advises helpers five minutes with the pings', () => {
    const helpers: Group = { ...HELPERS, advice: advice({ to: '5m', saving: 8.8 * M }) }
    expect(only(helpers).slice(2)).toEqual([
      "- Helpers: 5 minutes, with this plugin's pings. It saves about 8.8M (10.0%).",
      `  In force now: ${DEFAULT_WORDS}.`,
      `  The change: "subagentPromptCacheTtl": "5m" in the user's settings file, "~/.claude/settings.json".`,
      '  This setting covers every request outside the main conversation.',
    ])
  })

  test('names the line that changes headless runs, for a new lifetime for all and for one with exceptions', () => {
    const headless = (of: Group, over: Partial<Advice>) =>
      only({ ...of, now: 40 * M, advice: advice({ saving: 4 * M, ...over }) }).slice(1, -1)
    expect(headless(HEADLESS_5M, { to: '1h' })).toEqual([
      '- Headless runs, 5 minutes: 1 hour. It saves about 4.0M (10.0%).',
      `  The change: ${SET}=1h in what starts the runs. ${OUT}`,
    ])
    const exceptions = [{ folder: '"/p/a"', saving: 2 * M }]
    expect(headless(HEADLESS_5M, { to: '1h', exceptions })).toEqual([
      '- Headless runs, 5 minutes: 1 hour, and 5 minutes in the folders below. It saves about 4.0M (10.0%).',
      '  5 minutes in "/p/a": saves about 2.0M.',
      `  The change: ${SET}=1h in what starts the runs, and ${SET}=5m for these folders. ${OUT}`,
    ])
    expect(headless(HEADLESS_1H, { to: '1h', exceptions })).toEqual([
      '- Headless runs, 1 hour: 1 hour, and 5 minutes in the folders below. It saves about 4.0M (10.0%).',
      '  5 minutes in "/p/a": saves about 2.0M.',
      `  The change: ${SET}=5m in what starts the runs in these folders. ${OUT}`,
    ])
  })

  test('has the note about headless runs only when the analysis has it', () => {
    expect(report()).toContain('from 37.0M to 43.4M')
    const without = report({ analysis: { groups: ANALYSIS.groups } })
    expect(without).toContain('"promptCacheTtl": "1h"')
    expect(without).not.toContain('This setting covers headless runs')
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
      const [cells] = rows(report({ analysis: { groups: [{ ...MAIN, now: fortieths, at: { '5m': fortieths, '1h': fortieths } }] } }))
      expect(cells!.slice(7), String(fortieths)).toEqual([text, text, text, '-'])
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
      const group = { ...MAIN, lostTokens, requests: 1_234_567, runs: { '5m': 1200, '1h': 1000 } }
      const [cells] = rows(report({ analysis: { groups: [group] } }))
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

  test('rounds the percent of a saving down', () => {
    const saving = (verdict: Advice['verdict'], fortieths: number) =>
      only({ ...MAIN, now: 10_000, advice: advice({ verdict, saving: fortieths }) })[0]
    expect(saving('small', 497)).toContain('<0.1M (4.9%)')
    expect(saving('change', 500)).toContain('<0.1M (5.0%)')
    expect(saving('small', 499.9)).toContain('(4.9%)')
  })

  test('with no run in the window has no table and three lines', () => {
    const text = report({ analysis: { groups: [] }, neverWrote: 1 })
    expect(text).toContain(
      '(1 is one uncached input token).\n\nThere is no run in the window that wrote to the cache. ' +
        '1 run never wrote to the cache and is in no row.\n\n## Recommendations',
    )
    expect(text).not.toContain('|')
    expect(text).not.toContain('A wait is')
    expect(recommendations(text)).toEqual([NONE_MAIN, NONE_HEADLESS, NONE_HELPERS])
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

  test('names the settings that could not be read before the first recommendation', () => {
    const unread = 'Could not be read, and counted as not set: the managed settings.'
    expect(recommendations(report({ force: force({ unread: ['policy'] }) })).slice(0, 3)).toEqual([
      unread,
      '',
      '- Main conversations: 1 hour. It saves about 105.4M (29.9%).',
    ])
    expect(recommendations(report({ force: force({ unread: ['policy'], isOff: true }) })).slice(0, 2)).toEqual([unread, ''])
  })
})

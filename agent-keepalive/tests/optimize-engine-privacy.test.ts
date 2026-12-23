// what of a session log leaves it: docs/design.md, "Privacy". every text and
// every field that the plugin may not take holds a marker of its own, so that a
// failure names the place.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { toolFailed } from '../hooks/optimize'
import { T, row } from './optimize-fixtures'
import {
  ERROR_WORDS,
  FILE,
  ROOT,
  TEXTS,
  analyze,
  call,
  cells,
  command,
  couldNotRead,
  endings,
  headless,
  log,
  look,
  lossy,
  opened,
  optimize,
  prompt,
  report,
  seen,
  twoShort,
  watcher,
  written,
} from './optimize-harness'
import type { Optimize } from './optimize-harness'

const WATCHED = { plugins: [watcher] }

let marks = 0
const mark = () => `MARK-${++marks}`
const iso = (at: number) => new Date(T + at * 1000).toISOString()

/** an assistant row with a marker wherever nothing is taken */
const marked = (id: unknown, at: number, w: number, over: { timestamp?: string; model?: string; usage?: unknown } = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: over.timestamp ?? iso(at),
    entrypoint: 'cli',
    cwd: '/p/a',
    isSidechain: false,
    uuid: mark(),
    parentUuid: mark(),
    sessionId: mark(),
    version: mark(),
    gitBranch: mark(),
    requestId: mark(),
    userType: mark(),
    slug: mark(),
    unknownField: mark(),
    toolUseResult: { stdout: mark() },
    message: {
      id,
      model: over.model ?? 'claude-opus-5-6',
      role: mark(),
      stop_reason: mark(),
      unknownField: mark(),
      content: [
        { type: 'text', text: mark() },
        { type: 'thinking', thinking: mark(), signature: mark() },
        { type: 'tool_use', id: mark(), name: mark(), input: { command: mark() } },
      ],
      usage:
        'usage' in over
          ? over.usage
          : {
              input_tokens: 0,
              output_tokens: 7,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: w,
              service_tier: mark(),
              server_tool_use: { [mark()]: mark() },
              unknownField: mark(),
            },
    },
  })

/** rows of other kinds, and rows that are left out. the last two count as broken */
const others = () => [
  JSON.stringify({ type: 'user', timestamp: iso(1), cwd: mark(), message: { role: 'user', content: mark() } }),
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: mark() }] }, toolUseResult: mark() }),
  JSON.stringify({ type: 'system', content: mark() }),
  JSON.stringify({ type: 'summary', summary: mark() }),
  JSON.stringify({ type: 'attachment', attachment: { content: mark() } }),
  JSON.stringify({ type: 'file-history-snapshot', snapshot: { [mark()]: mark() } }),
  marked('m3', 2, 0, { usage: undefined }),
  marked('m4', 3, 9, { model: '<synthetic>' }),
  marked('m5', 0, 9, { timestamp: '2026-01-01T00:00:00.000Z' }),
  marked(undefined, 4, 9),
  // `Date.parse` reads `MARK-12` alone as a day in March
  marked('m6', 5, 9, { timestamp: `2026-12-01T${mark()}` }),
]

/** a helper's row of this agent type, with a marker in each field near it */
const helperRow = (agentType: unknown) =>
  JSON.stringify({
    ...JSON.parse(marked('helper', 0, 100_000)),
    attributionAgent: agentType,
    agentId: mark(),
    agentName: mark(),
    attributionSkill: mark(),
    attributionPlugin: mark(),
    description: mark(),
  })

/** a main conversation of two requests that is better on one hour and a helper's run, with markers all around them */
function markedLog(o: Optimize, extra: readonly string[] = []) {
  log(o, 'p/s/subagents/a.jsonl', [helperRow('code-reviewer')])
  log(o, 'p/s.jsonl', [marked('m1', 0, 100_000), ...others(), ...extra, marked('m2', 600, 100_000)])
  for (const source of ['policy', 'flag', 'local', 'project', 'user'] as const)
    o.settings[source] = { [mark()]: mark(), env: { X: mark() }, apiKeyHelper: mark(), promptCacheTtl: mark() }
  o.env.CLAUDE_CODE_PROMPT_CACHE_TTL = mark()
}

/** each answer of the tool, over all of its texts but those of a failure */
async function allAnswers($: Engine, o: Optimize): Promise<string[]> {
  const answers = [
    await analyze($), // no command
    await call($, { action: 'settings' }),
    await call($, { action: 'look', agentId: 'a1' }),
    await call($, { action: mark() }),
  ]
  await command($)
  answers.push(await analyze($), await look($, mark()), await look($), await analyze($))
  await prompt($, 'composer', { text: 'yes' })
  const text = await analyze($)
  // the log was read: two requests and one lost wait
  expect(cells(text, 'Main conversations').slice(2, 6)).toEqual(['1', '2', '1', '1'])
  answers.push(text)
  const { HOME, ...env } = o.env
  o.env = env
  answers.push(await look($))
  o.env = { HOME, ...env }
  return answers
}

/** no marker is in what the plugin did. the paths that it lists and reads are its own business */
function nothingMarked(o: Optimize, answers: readonly unknown[]) {
  if (answers.some(answer => String(answer).startsWith('# Prompt cache lifetime'))) expect(written(o)?.length).toBeGreaterThan(0)
  for (const answer of answers) expect(answer).not.toContain('MARK')
  const calls = seen(o).map(({ event, input: { path, ...input } }) =>
    JSON.stringify([event, input, event === 'fs.list' || event === 'fs.read' ? '' : path]),
  )
  expect(calls.filter((one) => one.includes('MARK'))).toEqual([])
  expect(JSON.stringify([o.w.toasts, o.w.writes, o.w.storeSets, o.w.stateSets])).not.toContain('MARK')
}

describe('nothing of a log but the listed fields', () => {
  test('is in an answer, or in a call that the plugin makes', async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    const answers = await allAnswers($, o)
    expect(answers.slice(0, 4)).toEqual([TEXTS.NO_COMMAND, expect.any(String), TEXTS.SUBAGENT, TEXTS.BAD_ACTION])
    expect(answers.slice(4, 6)).toEqual([TEXTS.NO_LOOK, TEXTS.BAD_DAYS])
    expect([answers[7], answers[9]]).toEqual([TEXTS.NO_ANSWER, TEXTS.NO_FOLDER])
    expect(couldNotRead(answers[8]!)).toBe('- What could not be read: 0 logs, 0 folders, 2 rows.')
    nothingMarked(o, answers)
  })

  test('also when rows are broken', async ($, on) => {
    const o = await optimize($, on)
    const whole = marked('m7', 6, 9)
    markedLog(o, [whole.slice(0, whole.indexOf('MARK', whole.indexOf('"text"')) + 6), mark()])
    const answers = await allAnswers($, o)
    expect(couldNotRead(answers[8]!)).toBe('- What could not be read: 0 logs, 0 folders, 4 rows.')
    nothingMarked(o, answers)
  })
})

test('from the command on, the plugin makes no call but these', async ($, on) => {
  const o = await optimize($, on)
  markedLog(o)
  const before = seen(o).length
  await allAnswers($, o)
  const calls = seen(o).slice(before)
  const events = new Set(calls.map((one) => one.event))
  expect([...events].sort()).toEqual([
    'clock.now',
    'clock.sleep',
    'env.get',
    'fs.list',
    'fs.read',
    'fs.write',
    'process.hookEnv',
    'settings.read',
    'store.get',
    'store.set',
    'tool.register',
  ])
  // one file is written, and one key of the store is used
  expect(calls.filter((one) => one.event === 'fs.write').map((one) => one.input.path)).toEqual([FILE])
  expect([...new Set(calls.filter((one) => one.event.startsWith('store.')).map((one) => one.input.key))]).toEqual(['reminder'])
})

describe("an engine call that fails: the answer is the design's, without the error's words, and the hook does not throw", () => {
  const ALL_SOURCES =
    "the managed settings, the settings given with --settings, the project's local settings file, the project's settings file, the user's settings file"

  test('a read', WATCHED, async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    o.fails = (event) => event === 'fs.read'
    const text = await report($)
    expect(text).toContain('(UTC), 0 session logs.')
    expect(couldNotRead(text)).toBe('- What could not be read: 2 logs, 0 folders, 0 rows.')
    nothingMarked(o, [text])
    expect(endings(o)).toEqual(['agent-keepalive: returned', 'agent-keepalive: returned'])
  })

  test('an answer that the plugin does not expect: what that throws is caught by the hook alone', WATCHED, async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    await command($)
    // an entry without a name
    o.listing = [{ kind: 'file' }]
    expect(await look($)).toBe(TEXTS.FAILED)
    expect(endings(o)).toEqual(['agent-keepalive: returned'])
  })

  test('the answer for a call that overran its time says nothing of the error', () => {
    // as the engine calls a `.catch` handler: the reason is in `next.error`
    const answer = toolFailed as (...args: unknown[]) => unknown
    const error = { kind: 'timeout', message: ERROR_WORDS }
    expect(answer({}, {}, { error, called: false })).toEqual({ result: TEXTS.FAILED })
  })

  test('a listing', WATCHED, async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    o.fails = (event) => event === 'fs.list'
    await command($)
    const text = await look($)
    expect(text.split('\n').slice(0, 2)).toEqual([
      'No session log was modified in the last 30 days.',
      '1 folder could not be listed: its logs are not counted.',
    ])
    nothingMarked(o, [text])
    expect(endings(o)).toEqual(['agent-keepalive: returned'])
  })

  test('each read of the settings', WATCHED, async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    o.fails = (event) => event === 'settings.read'
    const answers = [await call($, { action: 'settings' }), await report($)]
    expect(answers[0]!.split('\n').at(-2)).toBe(`Could not be read, and counted as not set: ${ALL_SOURCES}.`)
    expect(answers[1]).toContain(`\nCould not be read, and counted as not set: ${ALL_SOURCES}.\n`)
    nothingMarked(o, answers)
    expect(endings(o)).toEqual(Array(3).fill('agent-keepalive: returned'))
  })

  test('each read of the environment', WATCHED, async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    o.fails = (event) => event === 'env.get'
    await command($)
    const answers = [await look($), await call($, { action: 'settings' })]
    expect(answers[0]).toBe(TEXTS.NO_FOLDER)
    expect(answers[1]!.split('\n').slice(1, -1)).toEqual([
      expect.stringContaining('Everything else, helpers too: the default'),
      "An agent's own file can decide for that agent, with cacheTtl under experimental. The plugin does not read agent files.",
      'Could not be read, and counted as not set: the environment variable FORCE_PROMPT_CACHING_5M, the environment variable CLAUDE_CODE_PROMPT_CACHE_TTL, the environment variable CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL, the environment variable ENABLE_PROMPT_CACHING_1H, the environment variable DISABLE_PROMPT_CACHING.',
    ])
    nothingMarked(o, answers)
    expect(endings(o)).toEqual(['agent-keepalive: returned', 'agent-keepalive: returned'])
  })

  test('the clock', WATCHED, async ($, on) => {
    const o = await optimize($, on)
    markedLog(o)
    await command($)
    o.w.onClockNow = () => {
      throw new Error(ERROR_WORDS)
    }
    const text = await look($)
    o.w.onClockNow = undefined
    expect(text).toBe(TEXTS.FAILED)
    expect(await analyze($)).toBe(TEXTS.NO_LOOK)
    nothingMarked(o, [text])
    expect(endings(o)).toEqual(['agent-keepalive: returned', 'agent-keepalive: returned'])
  })
})

describe('what is taken from a log and is not in the report', () => {
  test('ids, entrypoints and the paths of logs', async ($, on) => {
    const o = await optimize($, on)
    const shown = { model: 'model-SHOWN', cwd: '/p/SHOWN', w: 100_000 }
    log(o, '-p-SHOWN/main.jsonl', [row('msg-SHOWN-1', 0, shown), row('msg-SHOWN-2', 600, shown)])
    log(o, '-p-SHOWN/s/subagents/a.jsonl', [row('msg-SHOWN-3', 0, shown), row('msg-SHOWN-4', 600, shown)])
    log(o, '-p-SHOWN/sdk.jsonl', [headless(0, '/p/named', { entrypoint: 'sdk-SHOWN' }), headless(600, '/p/named', { entrypoint: 'sdk-SHOWN' })])
    twoShort(o)
    const text = await report($)
    expect(opened(o)).toContain(`${ROOT}/-p-SHOWN/main.jsonl`)
    expect(cells(text, 'Main conversations').slice(2, 6)).toEqual(['1', '2', '1', '1'])
    expect(cells(text, 'Helpers').slice(2, 6)).toEqual(['1', '2', '1', '1'])
    for (const value of [text, written(o)!]) {
      expect(value).not.toContain('msg-SHOWN')
      expect(value).not.toContain('sdk-SHOWN')
      expect(value).not.toContain('-p-SHOWN')
    }
  })
})

describe('the folders in the report', () => {
  test('are clean, and at most 200 characters long', async ($, on) => {
    const o = await optimize($, on)
    twoShort(o)
    log(o, 'y/s.jsonl', lossy('/p/a\nb\u0007c\u001b[31m\u202ed\u2028e"f'))
    expect(await report($)).toContain('| "/p/a?b?c?[31m?d?e\'f" |')
    log(o, 'y/s.jsonl', lossy(`/${'y'.repeat(299)}`))
    expect(await report($)).toContain(`| "/${'y'.repeat(98)}…${'y'.repeat(100)}" |`)
  })


})

describe('a run whose rows lack a listed text', () => {
  /** the report on a marked run of two rows, in the log at `path`, and on two others */
  async function reportOn($: Engine, o: Optimize, change: (row: any) => void, path = 'private/s.jsonl'): Promise<string> {
    twoShort(o)
    const lines = [0, 600].map((at, i) => {
      const row = JSON.parse(marked(`m${i}`, at, 100_000))
      row.entrypoint = 'sdk-cli'
      change(row)
      return JSON.stringify(row)
    })
    log(o, path, lines)
    return report($)
  }

  test('has its folder in the report when its rows lack nothing', async ($, on) => {
    const o = await optimize($, on)
    const text = await reportOn($, o, () => {})
    expect(text).toContain('| "/p/a" |')
    nothingMarked(o, [text])
  })

  for (const field of ['timestamp', 'entrypoint', 'cwd', 'id', 'model'])
    for (const [form, value] of [
      ['missing', () => undefined],
      ['empty', () => ''],
      ['an object', () => ({ text: mark() })],
      ['an array', () => [mark()]],
    ] as const)
      test(`gives no other text of them: ${field} is ${form}`, async ($, on) => {
        const o = await optimize($, on)
        const text = await reportOn($, o, (row) => {
          ;(field === 'id' || field === 'model' ? row.message : row)[field] = value()
        })
        nothingMarked(o, [text])
      })

  // the agent type is a helper's: its log is under `subagents`
  for (const [form, value] of [
    ['missing', () => undefined],
    ['empty', () => ''],
    ['an object', () => ({ text: mark() })],
    ['an array', () => [mark()]],
  ] as const)
    test(`gives no other text of them: attributionAgent is ${form}`, async ($, on) => {
      const o = await optimize($, on)
      const text = await reportOn($, o, (row) => Object.assign(row, JSON.parse(helperRow(value()))), 'private/s/subagents/a.jsonl')
      expect(cells(text, 'Helpers').slice(2, 3)).toEqual(['1'])
      nothingMarked(o, [text])
    })
})

describe("no error's words reach an answer or the file", () => {
  for (const event of ['fs.write', 'store.get', 'store.set', 'process.hookEnv'])
    test(`when ${event} fails`, WATCHED, async ($, on) => {
      const o = await optimize($, on)
      markedLog(o)
      o.fails = (name) => name === event
      await command($)
      const answers = [await look($)]
      await prompt($)
      answers.push(await analyze($))
      expect(answers[1]).toContain('# Prompt cache lifetime')
      // the error's words start with the marker
      for (const answer of answers) expect(answer).not.toContain('MARK')
      expect(JSON.stringify([o.w.toasts, o.w.writes, o.w.storeSets, o.w.stateSets])).not.toContain('MARK')
      expect(endings(o)).toEqual(['agent-keepalive: returned', 'agent-keepalive: returned'])
    })
})

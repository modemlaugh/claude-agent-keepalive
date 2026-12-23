// which lifetime is in force, from what the engine answers: docs/design.md,
// "What is in force".
import { describe, expect, test } from 'claude-code/testing'
import { SETTINGS_PLACES } from './optimize-fixtures'
import type { Engine } from 'claude-code/testing'
import { ERROR_WORDS, call, gate, log, lossy, optimize, report, seen, seenOf, twoShort } from './optimize-harness'

const settings = async ($: Engine) => {
  const lines = (await call($, { action: 'settings' })).split('\n')
  expect(lines.pop()).toBe(SETTINGS_PLACES)
  return lines
}

describe('settings', () => {
  test('needs no command and no OK, and opens nothing', async ($, on) => {
    const o = await optimize($, on)
    o.settings.user = { promptCacheTtl: '1h' }
    const before = seen(o).length
    expect(await settings($)).toEqual([
      "Main conversation, headless runs too: 1h, from promptCacheTtl in the user's settings file.",
      "Everything else, helpers too: the default, which depends on how the use is billed; the lifetime in use in the report's table shows what it was.",
      "An agent's own file can decide for that agent, with cacheTtl under experimental. The plugin does not read agent files.",
      'The user\'s settings file: "~/.claude/settings.json".',
    ])
    const events = new Set(seen(o).slice(before).map((one) => one.event))
    expect([...events].sort()).toEqual(['clock.sleep', 'env.get', 'settings.read'])
  })

  test('reads each of the five sources once, and each variable', async ($, on) => {
    const o = await optimize($, on)
    await settings($)
    const sources = seenOf(o, 'settings.read').map((one) => one.source)
    expect(sources.sort()).toEqual(['flag', 'local', 'policy', 'project', 'user'])
    const names = seenOf(o, 'env.get').map((one) => one.name)
    for (const name of [
      'FORCE_PROMPT_CACHING_5M',
      'CLAUDE_CODE_PROMPT_CACHE_TTL',
      'CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL',
      'ENABLE_PROMPT_CACHING_1H',
      'DISABLE_PROMPT_CACHING',
      'CLAUDE_CONFIG_DIR',
      'HOME',
      'USERPROFILE',
    ])
      expect(names).toContain(name)
  })

  test('takes each variable for its own lifetime', async ($, on) => {
    const o = await optimize($, on)
    o.env = { CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '1h' }
    expect((await settings($)).slice(0, 2)).toEqual([
      'Main conversation, headless runs too: 5m, from the environment variable CLAUDE_CODE_PROMPT_CACHE_TTL.',
      'Everything else, helpers too: 1h, from the environment variable CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL.',
    ])
  })

  for (const [source, where] of [
    ['policy', 'the managed settings. Only whoever manages the managed settings can change it.'],
    ['flag', 'the settings given with --settings.'],
    ['local', "the project's local settings file."],
    ['project', "the project's settings file."],
    ['user', "the user's settings file."],
  ] as const) {
    test(`takes both keys from the source ${source}`, async ($, on) => {
      const o = await optimize($, on)
      o.settings[source] = { promptCacheTtl: '5m', subagentPromptCacheTtl: '1h' }
      expect((await settings($)).slice(0, 2)).toEqual([
        `Main conversation, headless runs too: 5m, from promptCacheTtl in ${where}`,
        `Everything else, helpers too: 1h, from subagentPromptCacheTtl in ${where}`,
      ])
    })
  }

  test('takes each switch for itself', async ($, on) => {
    const o = await optimize($, on)
    o.env = { ENABLE_PROMPT_CACHING_1H: '1' }
    expect((await settings($))[0]).toBe('Main conversation, headless runs too: 1h, from the environment variable ENABLE_PROMPT_CACHING_1H.')
    o.env.FORCE_PROMPT_CACHING_5M = '1'
    expect((await settings($))[0]).toBe('Main conversation, headless runs too: 5m, from the environment variable FORCE_PROMPT_CACHING_5M.')
    o.env = { DISABLE_PROMPT_CACHING: '1' }
    expect((await settings($))[0]).toBe('Prompt caching is off: the environment variable DISABLE_PROMPT_CACHING is set.')
  })

  test('sees a value that was changed since', async ($, on) => {
    const o = await optimize($, on)
    o.settings.user = { promptCacheTtl: '1h' }
    expect((await settings($))[0]).toContain('Main conversation, headless runs too: 1h, ')
    o.settings.user = { promptCacheTtl: '5m' }
    expect((await settings($))[0]).toContain('Main conversation, headless runs too: 5m, ')
  })

  test('waits before it reads, so that it sees a file that was changed right before', async ($, on) => {
    const o = await optimize($, on)
    const held = gate()
    o.holdSleep = held.wait
    const before = seen(o).length
    const pending = settings($)
    await held.reached
    expect(seen(o).slice(before).map((one) => [one.event, one.input.ms])).toEqual([['clock.sleep', 2000]])
    // the engine has read the changed file by now
    o.settings.user = { promptCacheTtl: '1h' }
    held.open()
    expect((await pending)[0]).toBe("Main conversation, headless runs too: 1h, from promptCacheTtl in the user's settings file.")
  })

  test('answers also when the wait fails, and an audit does not wait', async ($, on) => {
    const o = await optimize($, on)
    o.fails = (event) => event === 'clock.sleep'
    expect((await settings($))[0]).toContain('Main conversation, headless runs too: the default')
    o.fails = () => false
    twoShort(o)
    const before = seen(o).length
    await report($)
    expect(seen(o).slice(before).filter((one) => one.event === 'clock.sleep')).toEqual([])
  })

  test("names the user's settings file in the configuration folder", async ($, on) => {
    const o = await optimize($, on)
    expect((await settings($)).at(-1)).toBe('The user\'s settings file: "~/.claude/settings.json".')
    o.env.CLAUDE_CONFIG_DIR = '/c'
    expect((await settings($)).at(-1)).toBe('The user\'s settings file: "/c/settings.json".')
  })

  test("names a source and a variable whose read failed, without the error's words", async ($, on) => {
    const o = await optimize($, on)
    o.fails = (event, input) =>
      (event === 'settings.read' && input.source === 'flag') || (event === 'env.get' && input.name === 'FORCE_PROMPT_CACHING_5M')
    const lines = await settings($)
    expect(lines.at(-1)).toBe(
      'Could not be read, and counted as not set: the environment variable FORCE_PROMPT_CACHING_5M, the settings given with --settings.',
    )
    expect(lines.join('\n')).not.toContain(ERROR_WORDS.slice(0, 8))
  })
})

describe('the report', () => {
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) {
    test(`knows the temporary folder that ${name} names`, async ($, on) => {
      const o = await optimize($, on)
      twoShort(o)
      log(o, 'y/s.jsonl', lossy('/scratch/t/x'))
      expect(await report($)).toContain('| "/scratch/t/x" |')
      o.env[name] = '/scratch/t'
      expect(await report($)).toContain('| temporary folders |')
    })
  }
})

// the OK to read the logs, and the number of days: docs/design.md, "The tool"
// and "The OK".
import { describe, expect, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'
import type { On } from 'claude-code'
import { endSession } from './engine-harness'
import type { Optimize } from './optimize-harness'
import {
  DAY,
  NOW,
  TEXTS,
  analyze,
  call,
  command,
  gate,
  headless,
  listed,
  log,
  look,
  opened,
  optimize,
  prompt,
  report,
  seen,
  seenOf,
} from './optimize-harness'

const LOG = '/home/u/.claude/projects/p/s.jsonl'
const TITLE = '# Prompt cache lifetime: the last 30 days'

/** a session with one log */
async function start($: Engine, on: On): Promise<Optimize> {
  const o = await optimize($, on)
  log(o, 'p/s.jsonl', [headless(0, '/p/a')])
  return o
}

/** `analyze` is refused with this text, no log is opened and no file is written */
async function refused($: Engine, o: Optimize, text: string) {
  expect(await analyze($)).toBe(text)
  expect(opened(o)).toEqual([])
  expect(seenOf(o, 'fs.write')).toEqual([])
}

/** `analyze` gives the report, from the log */
async function reported($: Engine, o: Optimize) {
  expect(await analyze($)).toContain(TITLE)
  expect(opened(o)).toEqual([LOG])
}

/** an inline plugin above the tested one, that says how the plugin's hook on each prompt ended */
const promptWatcher: Plugin = {
  name: 'prompt-watcher',
  tier: 'prepend',
  register(on) {
    on('prompt.submit', async ($, e, next) => {
      const answer = await next(e)
      $.ui.log(String(next.trace.find((link) => link.plugin === 'agent-keepalive')?.outcome))
      return answer
    })
  },
}

test('no prompt makes the plugin fail: before a look, after one, or dropped', { plugins: [promptWatcher] }, async ($, on) => {
  const o = await start($, on)
  await prompt($)
  await command($)
  await look($)
  await prompt($)
  o.promptAnswer = { drop: 'x' }
  await prompt($)
  const endings = o.heard.flatMap((one) => (one.plugin === 'prompt-watcher' && one.event === 'ui.log' ? [one.input.text] : []))
  expect(endings).toEqual(['returned', 'returned', 'returned'])
})

describe('analyze is refused', () => {
  test('with no command', async ($, on) => {
    const o = await start($, on)
    await prompt($)
    await refused($, o, TEXTS.NO_COMMAND)
  })

  test('before a look', async ($, on) => {
    const o = await start($, on)
    await command($)
    await prompt($)
    await refused($, o, TEXTS.NO_LOOK)
  })

  test('after a look with no prompt since', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await refused($, o, TEXTS.NO_ANSWER)
  })

  test('after a second look with no prompt since', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    await look($)
    await refused($, o, TEXTS.NO_ANSWER)
  })

  test('after a prompt that came before the look', async ($, on) => {
    const o = await start($, on)
    await command($)
    await prompt($)
    await look($)
    await refused($, o, TEXTS.NO_ANSWER)
  })

  test('after the command was typed again, until a new look', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    await command($)
    await refused($, o, TEXTS.NO_LOOK)
    await prompt($)
    await refused($, o, TEXTS.NO_LOOK)
  })

  for (const origin of [
    { kind: 'plugin', name: 'another' },
    { kind: 'task-notification' },
    { kind: 'scheduled-trigger' },
    { kind: 'peer' },
    { kind: 'channel', server: 'a-server' },
    { kind: 'peer-send-message' },
    { kind: 'coordinator' },
    { kind: 'auto-continuation' },
    { kind: 'unclassified' },
    { kind: 'projects-relay' },
    { kind: 'observer' },
    { kind: 'observer-activity' },
    undefined,
  ]) {
    test(`after a prompt that is not a person's: ${origin?.kind ?? 'no origin'}`, async ($, on) => {
      const o = await start($, on)
      await command($)
      await look($)
      await prompt($, 'composer', { origin })
      expect(o.prompts).toHaveLength(1)
      await refused($, o, TEXTS.NO_ANSWER)
    })
  }

  test("after the command's own prompt", async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($, 'composer', { command: { name: 'agent-keepalive', args: '' } })
    expect(o.prompts).toHaveLength(1)
    await refused($, o, TEXTS.NO_ANSWER)
  })

  test('after a prompt that was dropped, until one that enters', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    o.promptAnswer = { drop: 'x' }
    await prompt($)
    await refused($, o, TEXTS.NO_ANSWER)
    o.promptAnswer = undefined
    await prompt($)
    await reported($, o)
  })

  test('after a prompt that failed on its way in, until one that enters', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    o.isPromptLost = true
    await expect(prompt($)).rejects.toThrow('prompt.submit')
    await refused($, o, TEXTS.NO_ANSWER)
    o.isPromptLost = false
    await prompt($)
    await reported($, o)
  })

  for (const reason of ['clear', 'resume', 'other'] as const) {
    test(`after the session ended: ${reason}`, async ($, on) => {
      const o = await start($, on)
      await command($)
      await look($)
      await prompt($)
      await endSession($, o.w, reason, 'session-2')
      await prompt($)
      await refused($, o, TEXTS.NO_COMMAND)
    })
  }

  test('after a look with no command, which says so', async ($, on) => {
    const o = await start($, on)
    expect((await look($)).split('\n').at(-1)).toBe(
      'The user has not typed /agent-keepalive optimize in this session, so `analyze` is refused: ask the user to type it.',
    )
    await prompt($)
    await refused($, o, TEXTS.NO_COMMAND)
  })
})

describe('analyze runs', () => {
  for (const kind of ['composer', 'bridge', 'slack-ping', 'sdk']) {
    test(`after a person's prompt: ${kind}`, async ($, on) => {
      const o = await start($, on)
      await command($)
      await look($)
      await prompt($, kind)
      await reported($, o)
    })
  }

  test("after a person's prompt that is marked as not shown", async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($, 'composer', { isMeta: true })
    await reported($, o)
  })

  test('after two prompts of which the later one was dropped', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    o.promptAnswer = { drop: 'x' }
    await prompt($)
    await reported($, o)
  })

  test('while the prompt is still on its way in', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    const entering = gate()
    o.holdPrompt = entering.wait
    const answered = prompt($)
    await entering.reached
    await reported($, o)
    entering.open()
    expect(await answered).toEqual({ text: 'yes' })
  })

  test('after a look that was refused, which changes nothing', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    expect(await look($, 0)).toBe(TEXTS.BAD_DAYS)
    await reported($, o)
  })

  test('a second time on one OK', async ($, on) => {
    const o = await start($, on)
    const first = await report($)
    expect(first).toContain(TITLE)
    expect(await analyze($)).toBe(first)
    expect(opened(o)).toEqual([LOG, LOG])
  })

  test('after the command alone and with another word, which change nothing', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    await command($, '')
    await command($, 'help')
    await reported($, o)
  })

  test('to its end when another look answers meanwhile, on its own window', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    const reading = gate()
    o.holdRead = reading.wait
    const running = analyze($)
    await reading.reached
    expect(await look($, 7)).toContain('in the last 7 days')
    reading.open()
    expect(await running).toContain(TITLE)
    expect(await analyze($)).toBe(TEXTS.NO_ANSWER)
  })
})

describe('a new round stops what is still running', () => {
  test('a look answers that it was stopped, and does not count', async ($, on) => {
    const o = await start($, on)
    await command($)
    const listing = gate()
    o.holdList = listing.wait
    const running = look($)
    await listing.reached
    await command($)
    listing.open()
    expect(await running).toBe(TEXTS.STOPPED)
    await prompt($)
    await refused($, o, TEXTS.NO_LOOK)
  })

  test('an analyze reads no further after the session ended', async ($, on) => {
    const o = await optimize($, on)
    // zeros: one long line without a newline
    for (const path of ['p/a.jsonl', 'p/b.jsonl'])
      o.files.set(`/home/u/.claude/projects/${path}`, { bytes: new Uint8Array(9_000_000), mtimeMs: NOW - DAY })
    await command($)
    await look($)
    await prompt($)
    const reading = gate()
    o.holdRead = reading.wait
    const running = analyze($)
    await reading.reached
    await o.w.clock.settle()
    const before = opened(o).length
    await endSession($, o.w, 'clear', 'session-2')
    reading.open()
    expect(await running).toBe(TEXTS.STOPPED)
    await o.w.clock.settle()
    expect(opened(o)).toHaveLength(before)
    expect(before).toBe(2)
  })
})

describe('the calls that are refused for their input or their caller', () => {
  test('every action from a subagent, which changes nothing', async ($, on) => {
    const o = await start($, on)
    await command($)
    await look($)
    await prompt($)
    const before = seen(o).length
    for (const action of ['analyze', 'look', 'settings']) expect(await call($, { action, agentId: 'a1' })).toBe(TEXTS.SUBAGENT)
    expect(seen(o)).toHaveLength(before)
    await reported($, o)
  })

  test('an action that is missing or unknown', async ($, on) => {
    const o = await start($, on)
    await command($)
    const before = seen(o).length
    for (const input of [{ action: 'scan' }, {}, { action: 7 }]) expect(await call($, input)).toBe(TEXTS.BAD_ACTION)
    expect(seen(o)).toHaveLength(before)
  })

  test('days with another action is ignored', async ($, on) => {
    await start($, on)
    expect(await call($, { action: 'settings', days: 0 })).toContain('Main conversation, headless runs too: ')
  })
})

describe('a look', () => {
  test('opens no file', async ($, on) => {
    const o = await start($, on)
    await command($)
    const before = seen(o).length
    expect(await look($)).toBe(
      '1 session log was modified in the last 30 days, less than 1 MB in all. None was opened: only names, sizes and dates were looked at.\n' +
        'Where: "~/.claude/projects", the logs of all projects on this computer. The user\'s settings file: "~/.claude/settings.json".\n' +
        'Use the text in the skill\'s "Ask first" to tell the user these numbers and places, what `analyze` will read, what of it reaches you, and where a change can go. Ask for an OK in your reply and end your turn. Call `analyze` only after a yes.',
    )
    const events = new Set(seen(o).slice(before).map((one) => one.event))
    expect([...events].sort()).toEqual(['clock.now', 'env.get', 'fs.list'])
  })

  for (const [days, window, oldest] of [
    [undefined, 'in the last 30 days', 30],
    [1, 'in the last 1 day', 1],
    [365, 'in the last 365 days', 365],
  ] as const) {
    test(`with ${days ?? 'no'} days counts the logs of that window`, async ($, on) => {
      const o = await optimize($, on)
      const last = NOW - oldest * DAY
      log(o, 'p/in.jsonl', [], last)
      log(o, 'p/out.jsonl', [], last - 1)
      log(o, 'p/old.jsonl', [], last - DAY)
      await command($)
      expect(await look($, days)).toContain(`1 session log was modified ${window}, `)
    })
  }

  for (const days of [0, 366, 1.5, 'abc', '30', null, -1]) {
    test(`with ${JSON.stringify(days)} days is refused, and nothing is listed`, async ($, on) => {
      const o = await start($, on)
      await command($)
      expect(await look($, days)).toBe(TEXTS.BAD_DAYS)
      expect(listed(o)).toEqual([])
      expect(seenOf(o, 'fs.write')).toEqual([])
    })
  }
})

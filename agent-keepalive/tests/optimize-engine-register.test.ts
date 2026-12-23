// the command and the tool's registration: docs/design.md, "The tool".
import { describe, expect, test } from 'claude-code/testing'
import { at, claimByNewCopy } from './engine-harness'
import { command, optimize, prompt, seen } from './optimize-harness'

// word for word as the design has it.
const REGISTRATION = {
  name: 'optimize',
  description:
    "The numbers for /agent-keepalive optimize, from this computer's session logs. Use it only as that skill says. `look` counts the session logs of the last `days` days: names, sizes and dates only, it opens none. `analyze` reads the logs of the last `look`, writes one line of numbers for each run to a file in the plugin's data folder, and returns the report. It is refused until the user has answered after that `look`: tell the user what will be read and what of it reaches you, ask for an OK and end your turn. `settings` says which prompt cache lifetime is in force in this session's folder, and what decides it.",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['look', 'analyze', 'settings'], description: 'What to do.' },
      days: { type: 'integer', description: 'For look: a whole number from 1 to 365. 30 when left out.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  isDeferred: true,
}

describe('the tool is registered by the command with the word optimize', () => {
  for (const name of ['agent-keepalive', 'agent-keepalive:agent-keepalive']) {
    test(`as ${name}, before the command goes on`, async ($, on) => {
      const o = await optimize($, on)
      expect(await command($, 'optimize', name)).toEqual({ text: 'the command ran' })
      expect(o.registered).toEqual([REGISTRATION])
      expect(o.commands).toEqual([
        { command: name, args: 'optimize', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } },
      ])
      const order = o.heard.map((one) => one.event).filter((event) => event === 'tool.register' || event === 'command.run')
      expect(order).toEqual(['tool.register', 'command.run'])
    })
  }

  for (const args of ['optimize 90', '  optimize  ', 'optimize\t7']) {
    test(`with the words ${JSON.stringify(args)}, which go on unchanged`, async ($, on) => {
      const o = await optimize($, on)
      await command($, args)
      expect(o.registered).toEqual([REGISTRATION])
      expect(o.commands.map((one) => one.args)).toEqual([args])
    })
  }

  test('the command typed again registers it again', async ($, on) => {
    const o = await optimize($, on)
    await command($)
    await command($)
    expect(o.registered).toEqual([REGISTRATION, REGISTRATION])
  })

  test('a registration that fails does not hold up the command', async ($, on) => {
    const o = await optimize($, on)
    let tries = 0
    o.fails = (event) => event === 'tool.register' && ++tries > 0
    expect(await command($)).toEqual({ text: 'the command ran' })
    expect(tries).toBe(1)
  })
})

describe('the tool is not registered', () => {
  test("at the session's start", async ($, on) => {
    const o = await optimize($, on)
    await at(o.w, 10_000)
    expect(o.w.timers).not.toEqual([])
    expect(o.registered).toEqual([])
  })

  test('by the command alone or with another word', async ($, on) => {
    const o = await optimize($, on)
    for (const args of ['', 'help', 'Optimize', 'OPTIMIZE', 'optimized', 'optimize90', 'now optimize']) await command($, args)
    expect(o.commands).toHaveLength(7)
    expect(o.registered).toEqual([])
  })

  test('by another command', async ($, on) => {
    const o = await optimize($, on)
    for (const name of ['compact', 'other:agent-keepalive', 'agent-keepalive-x']) await command($, 'optimize', name)
    expect(o.commands).toHaveLength(3)
    expect(o.registered).toEqual([])
  })

  for (const [name, version] of [
    ['too old', { version: '2.1.338', base: '2.1.338' }],
    ['not known', 'throws'],
  ] as const) {
    test(`on a Claude Code whose version is ${name}`, async ($, on) => {
      const o = await optimize($, on, { version })
      expect(await command($)).toEqual({ text: 'the command ran' })
      expect(await prompt($)).toEqual({ text: 'yes' })
      expect(seen(o).map((one) => one.event)).toEqual(['session.version', 'ui.toast'])
    })
  }

  test('by a copy of the plugin that another one replaced', async ($, on) => {
    const o = await optimize($, on)
    claimByNewCopy(o.w)
    await at(o.w, 5_000)
    expect(o.w.stateRefusals).toHaveLength(1)
    expect(await command($)).toEqual({ text: 'the command ran' })
    expect(o.registered).toEqual([])
  })
})

describe('a command and a prompt pass on unchanged', () => {
  test('a prompt that enters', async ($, on) => {
    const o = await optimize($, on)
    await command($)
    const over = { text: 'a text', isMeta: true, wait: true, context: ['c'] }
    expect(await prompt($, 'composer', over)).toEqual({ text: 'a text' })
    expect(o.prompts).toEqual([{ origin: { kind: 'composer' }, ...over }])
  })

  test('a prompt that is dropped', async ($, on) => {
    const o = await optimize($, on)
    o.promptAnswer = { drop: 'not now' }
    expect(await prompt($)).toEqual({ drop: 'not now' })
    expect(o.prompts).toHaveLength(1)
  })
})

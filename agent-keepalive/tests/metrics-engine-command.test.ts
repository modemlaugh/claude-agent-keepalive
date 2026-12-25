// `/agent-keepalive metrics`, as the engine raises it: what it answers, what it
// reads and what it passes on. docs/design.md, "What the pings saved". the
// logs are made up.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import { METRICS_TEXTS } from '../hooks/core/metrics'
import { SWITCH_TEXTS } from '../hooks/core/session-switch'
import {
  DATA, LOG, LONG, OPUS, PLUGIN, SECOND, T0,
  answer, at, callsOf, claimByNewCopy, endSession, release, row, session,
} from './engine-harness'
import type { Options, World } from './engine-harness'

const DAY = 86_400 * SECOND
const NAMES = [PLUGIN, `${PLUGIN}:${PLUGIN}`]
const BENEATH = 'the command ran'
const OTHER = `${DATA}/logs/session-0.jsonl`

const type = ($: Engine, args: string, name = PLUGIN) =>
  $.command.run({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
const textOf = async ($: Engine) => (await type($, 'metrics') as { text: string }).text
const shown = (text: string) => ({ text, isTextDisplayOnly: true })

async function start($: Engine, on: On, options: Options = {}) {
  const passed: string[] = []
  on('command.run', (_$, e) => {
    passed.push(e.args)
    return { text: BENEATH } as never
  })
  on('turn.complete', () => ({ text: '' }))
  const w = await session($, on, options)
  return { w, passed }
}

/** a wait's ping and `return` lines: 39,801 kept, saved 47,761 at the read price 0.05 */
function waitLines(helper: string, gen: number, cost: number): string {
  const common = { v: 1, session: 's', helper, gen, model: OPUS, ttl: '5m' }
  const ping = { ...common, at: gen + 280 * SECOND, event: 'ping', cost, read: 39_855 }
  const back = { ...common, at: gen + 335 * SECOND, event: 'return', nextAt: gen + 330 * SECOND, pings: 1, spent: cost, prefix: 40_000, read: 39_855, write: 197, input: 2, kept: 'whole', keptTokens: 39_801 }
  return `${JSON.stringify(ping)}\n${JSON.stringify(back)}\n`
}

const logs = (w: World) => {
  w.files.set(LOG, waitLines('a', T0 - 1_000 * SECOND, 2_000))
  w.files.set(OTHER, waitLines('b', T0 - 2_000 * SECOND, 3_000))
}

/** the world's files, of which `path` lists and does not read */
function unreadable(w: World, path: string) {
  class Files extends Map<string, string> {
    override get(key: string) {
      return key === path ? undefined : super.get(key)
    }
  }
  w.files = new Files(w.files)
}

const PART = (heading: string, waits: number, saved: string, cost: string) =>
  `${heading}:\nThe pings kept the cache for ${waits} of ${waits} ${waits === 1 ? 'wait' : 'waits'} longer than 5 minutes.\nSaved: about ${saved} tokens. The pings cost about ${cost}.`
const BOTH = [PART('This session', 1, '48,000', '2,000'), PART('Last 30 days on this computer', 2, '96,000', '5,000'), METRICS_TEXTS.PRICES].join('\n\n')

describe('the answer', () => {
  for (const name of NAMES) {
    test(`under the name ${name}: from the logs, for the person alone, with no model call`, async ($, on) => {
      const { w, passed } = await start($, on)
      logs(w)
      expect(await type($, 'metrics', name)).toEqual(shown(BOTH))
      expect([passed, w.calls, w.writes]).toEqual([[], [], []])
    })
  }

  test('counts a wait that the plugin pinged and measured itself', { timeoutMs: LONG }, async ($, on) => {
    const usage = (read: number, write: number) => [{ model: OPUS, input_tokens: 10, output_tokens: 5, cache_read_input_tokens: read, cache_creation_input_tokens: write }]
    const helper = (at: number, read: number, write: number): AgentInfo => ({ ...row('helper-a', { at }), tokenCount: 99_900, usage: usage(read, write) })
    const { w } = await start($, on, { agents: [helper(T0, 100_000, 40_000)] })
    await at(w, 330 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(1)
    w.agents = [helper(T0 + 329 * SECOND, 199_500, 40_402)]
    await $.turn.complete({
      answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', agentId: 'helper-a',
    } as Parameters<Engine['turn']['complete']>[0])
    // 99,500 kept: 119,400 at the read price 0.05; the ping's cost 6,125
    expect(await textOf($)).toContain(PART('This session', 1, '120,000', '6,100'))
  })

  test('counts a wait that went on over a /clear in the new session, with all its pings', { timeoutMs: LONG }, async ($, on) => {
    const usage = (read: number, write: number) => [{ model: OPUS, input_tokens: 10, output_tokens: 5, cache_read_input_tokens: read, cache_creation_input_tokens: write }]
    const helper = (at: number, read: number, write: number): AgentInfo => ({ ...row('helper-a', { at }), tokenCount: 99_900, usage: usage(read, write) })
    const { w } = await start($, on, { agents: [helper(T0, 100_000, 40_000)] })
    await at(w, 275 * SECOND)
    await endSession($, w, 'clear', 'session-2')
    await at(w, 600 * SECOND)
    expect(callsOf(w, 'helper-a')).toHaveLength(2)
    w.agents = [helper(T0 + 601 * SECOND, 199_500, 40_402)]
    await at(w, 620 * SECOND)
    // the first ping's line is in the former session's log: its cost is on the `return` line
    expect(await textOf($)).toContain(PART('This session', 1, '120,000', '12,000'))
  })

  test('waits for a line whose state is still being saved', { timeoutMs: LONG }, async ($, on) => {
    const { w } = await start($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272 * SECOND)
    w.stateSetMs = 20 * SECOND
    await release(w, 'helper-a')
    expect(w.files.has(LOG), 'the state is not saved yet').toBe(false)
    const answered = textOf($)
    await at(w, 300 * SECOND)
    expect(await answered).toContain('This session:\nPings were sent, and no wait that had one is measured yet.')
  })

  test('reads the plugin’s log folder and nothing else', async ($, on) => {
    const { w } = await start($, on)
    logs(w)
    w.files.set(`${DATA}/audit.jsonl`, waitLines('audit', T0 - 500 * SECOND, 9_000))
    w.files.set(`${DATA}/logs/notes.txt`, waitLines('notes', T0 - 500 * SECOND, 9_000))
    expect(await type($, 'metrics')).toEqual(shown(BOTH))
  })

  test('opens no file older than 30 days', async ($, on) => {
    const { w } = await start($, on)
    logs(w)
    w.clockShift = 31 * DAY
    const before = w.engineCalls.length
    expect(await textOf($)).toContain('Last 30 days on this computer:\nThere is no log, so there is nothing to count.')
    // the session's own file, for the first part, and no other
    expect(w.engineCalls.slice(before).filter(one => one === 'fs.read')).toHaveLength(1)
  })

  test('right after a /clear, the session is the new one', async ($, on) => {
    const { w } = await start($, on)
    logs(w)
    await endSession($, w, 'clear', 'session-2')
    expect(await textOf($)).toContain('This session:\nThere is no log, so there is nothing to count.')
  })

  test('while the pings are off, the same', async ($, on) => {
    const { w } = await start($, on)
    await type($, 'off')
    logs(w)
    expect(await type($, 'metrics')).toEqual(shown(BOTH))
  })

  test('with no log yet', async ($, on) => {
    await start($, on)
    expect(await type($, 'metrics')).toEqual(shown('This session:\nThere is no log, so there is nothing to count.\n\nLast 30 days on this computer:\nThere is no log, so there is nothing to count.'))
  })
})

describe('what cannot be read', () => {
  test('one file of the 30 days', async ($, on) => {
    const { w } = await start($, on)
    logs(w)
    unreadable(w, OTHER)
    const text = await textOf($)
    expect(text).toContain(`${PART('Last 30 days on this computer', 1, '48,000', '2,000')}\n${METRICS_TEXTS.GAP}`)
    expect(text).toContain(`${PART('This session', 1, '48,000', '2,000')}\n\n`)
  })

  test('the session’s own file', async ($, on) => {
    const { w } = await start($, on)
    logs(w)
    unreadable(w, LOG)
    expect(await textOf($)).toContain('This session:\nThe log could not be read, so what the pings saved is not known.')
  })

  test('the folder', async ($, on) => {
    const { w } = await start($, on)
    logs(w)
    class Files extends Map<string, string> {
      override keys(): MapIterator<string> {
        throw new Error('the folder cannot be listed in the test')
      }
    }
    const files = new Files()
    for (const [path, text] of w.files) files.set(path, text)
    w.files = files
    expect(await type($, 'metrics')).toEqual(shown(METRICS_TEXTS.NOT_READ))
  })

  test('a plugin with no data folder keeps no log', async ($, on) => {
    const { passed } = await start($, on, { hookEnv: {} })
    expect(await type($, 'metrics')).toEqual(shown(METRICS_TEXTS.NO_LOG))
    expect(passed).toEqual([])
  })
})

describe('the other forms', () => {
  test('a word after `metrics` gets the form, with no read', async ($, on) => {
    const { w, passed } = await start($, on)
    logs(w)
    const before = w.engineCalls.length
    expect(await type($, 'metrics 30')).toEqual(shown(METRICS_TEXTS.HELP))
    expect([w.engineCalls.slice(before), passed]).toEqual([[], []])
  })

  test('a session whose start left no state says that the plugin is not ready', async ($, on) => {
    // with no session id the plugin sits the session out (docs/design.md, "An unknown runtime")
    const { passed } = await start($, on, { sessionId: '' })
    expect(await type($, 'metrics')).toEqual(shown(SWITCH_TEXTS.NOT_READY))
    expect(passed).toEqual([])
  })

  test('on a Claude Code that is too old the command is passed on', async ($, on) => {
    const { w, passed } = await start($, on, { version: { version: '2.1.338' } })
    const before = w.engineCalls.length
    expect(await type($, 'metrics')).toEqual({ text: BENEATH })
    expect([passed, w.engineCalls.slice(before)]).toEqual([['metrics'], []])
  })

  test('a copy that another copy replaced passes it on', async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    claimByNewCopy(w)
    await at(w, 10 * SECOND)
    expect(await type($, 'metrics')).toEqual({ text: BENEATH })
    expect(passed).toEqual(['metrics'])
  })

  test('a copy that learns at the command that another copy replaced it passes it on', async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    claimByNewCopy(w)
    // the command takes the new id at once, and the write of it is refused.
    w.sessionId = 'session-2'
    expect(await type($, 'metrics')).toEqual({ text: BENEATH })
    expect(passed).toEqual(['metrics'])
  })

  test('a copy that another copy replaces while the command waits for the state passes it on', { timeoutMs: LONG }, async ($, on) => {
    const { w, passed } = await start($, on, { agents: [row('helper-a')] })
    answer(w, 'helper-a', 'held')
    await at(w, 272 * SECOND)
    w.stateSetMs = 20 * SECOND
    await release(w, 'helper-a')
    const answered = type($, 'metrics')
    claimByNewCopy(w)
    await at(w, 300 * SECOND)
    expect(await answered).toEqual({ text: BENEATH })
    expect(passed).toEqual(['metrics'])
  })
})

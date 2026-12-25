// an engine call that is not there (docs/design.md, "An unknown runtime"). the
// kit cannot take one method off the plugin's `$`, so these tests run the
// wiring on a `$` of their own, with that method deleted: a call of it then
// throws where it is made, before there is a promise to catch.
//
// the wiring's module keeps its state from one test of this file to the next,
// as one copy of the plugin does over several session starts. so the test of a
// missing $.session.version comes first: a version once read is not read again.
// the order of the others matters too, as their comments say.
import { expect, test } from 'claude-code/testing'
import { register } from '../hooks/register'
import { TEXTS } from '../hooks/core/optimize'
import { REMINDER_TEXTS } from '../hooks/core/reminder'
import { METRICS_TEXTS } from '../hooks/core/metrics'
import { SWITCH_TEXTS } from '../hooks/core/session-switch'
import { DATA, LOG, OPUS, REUSED, SESSION, T0, row } from './engine-harness'

const HOME = '/home/u'
const PROJECTS = `${HOME}/.claude/projects`
const PINGED = ['helper-a']
// a calibration of an earlier session, as the store holds it from the first
// ping that reused a cache on: with observations.
const LEARNED = {
  pingAfterMs: 270_000,
  delays: [],
  lateness: [],
  unshared: [{ project: '/projects/demo', type: 'general-purpose', seen: [{ id: 'earlier@1', at: T0 - 1_000, zero: false }] }],
}

type Hooks = Record<string, (...args: unknown[]) => Promise<unknown>>
type World = ReturnType<typeof world>

// the hooks as `register` names them.
function hooksOf(): Hooks {
  const hooks: Hooks = {}
  const on = (event: string, matcherOrHook: unknown, hook?: unknown) => {
    hooks[event] = (hook ?? matcherOrHook) as Hooks[string]
    return { catch: () => undefined }
  }
  register(on as never, {} as never)
  return hooks
}

// an engine with everything that the plugin calls, but for `missing`: each
// name is a method ("store.get") or a whole noun ("store").
function world(...missing: string[]) {
  const w = {
    now: T0,
    // the timers that were not cancelled: each fires at a tick.
    timers: new Set<() => void>(),
    pings: [] as string[],
    toasts: [] as string[],
    files: new Map<string, string>(),
    store: new Map<string, unknown>(),
    versions: new Map<string, number>(),
    state: { value: undefined as unknown, version: 0 },
    // when set, what $.clock.every answers, in place of a timer.
    odd: null as { answer: unknown } | null,
    hooks: hooksOf(),
    $: {} as Record<string, Record<string, unknown>>,
  }
  const copy = (value: unknown) => (value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as unknown))
  w.$ = {
    session: { version: async () => ({ version: '2.1.354' }), id: async () => SESSION, root: async () => '/projects/demo' },
    clock: {
      now: async () => w.now,
      every: (_ms: number, fn: () => void) => {
        w.timers.add(fn)
        return w.odd === null ? { cancel: () => w.timers.delete(fn) } : w.odd.answer
      },
      sleep: async () => undefined,
    },
    agent: { list: async () => [row('helper-a')] },
    model: {
      complete: async (request: { from: { agentId: string } }) => {
        w.pings.push(request.from.agentId)
        return { isAnswered: true, text: 'ok', usage: REUSED }
      },
    },
    state: {
      get: async () => ({ value: copy(w.state.value), version: w.state.version }),
      set: async (_key: unknown, value: unknown) => {
        w.state = { value: copy(value), version: w.state.version + 1 }
        return { isSet: true, version: w.state.version }
      },
    },
    store: {
      get: async (key: string, options?: { isVersioned?: boolean }) =>
        options?.isVersioned ? { value: w.store.get(key), version: w.versions.get(key) ?? 0 } : w.store.get(key),
      set: async (key: string, value: unknown) => {
        w.store.set(key, copy(value))
        w.versions.set(key, (w.versions.get(key) ?? 0) + 1)
        return { isSet: true, version: w.versions.get(key) }
      },
    },
    process: { hookEnv: async () => ({ CLAUDE_PLUGIN_DATA: DATA }) },
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    settings: { read: async () => ({}) },
    fs: {
      read: async (path: string, options?: { as?: string }) => {
        const text = w.files.get(path)
        if (text === undefined) throw new Error('no such file in the test')
        return options?.as === 'bytes' ? { base64: btoa(text) } : text
      },
      write: async (path: string, text: string) => void w.files.set(path, text),
      exists: async (path: string) => [...w.files.keys()].some(one => one === path || one.startsWith(`${path}/`)),
      list: async (folder: string) => {
        const found = new Map<string, unknown>()
        for (const [path, text] of w.files) {
          if (!path.startsWith(`${folder}/`)) continue
          const [name = '', ...below] = path.slice(folder.length + 1).split('/')
          found.set(name, { name, kind: below.length > 0 ? 'dir' : 'file', size: text.length, mtimeMs: 0, isLink: false })
        }
        return [...found.values()]
      },
      remove: async (path: string) => void w.files.delete(path),
    },
    ui: { toast: (text: string) => void w.toasts.push(text), invalidate: () => {} },
    tool: { register: async () => ({ tool: 'mcp__agent-keepalive__optimize' }) },
  }
  for (const name of missing) {
    const [noun = '', method] = name.split('.')
    if (method === undefined) delete w.$[noun]
    else delete w.$[noun]![method]
  }
  return w
}

// lets what the wiring started and did not await come to its end: every call of
// this engine answers at once.
async function settle() {
  for (let i = 0; i < 1_000; i++) await null
}

// each of these rejects when the hook lets an error out.
async function start(w: World) {
  const result = await w.hooks['session.start']!(w.$, { cwd: '/projects/demo', surface: 'terminal', isInteractive: true }, async () => 'beneath')
  await settle()
  return result
}
async function tickAt(w: World, ms: number) {
  w.now = T0 + ms
  for (const fire of w.timers) fire()
  await settle()
}
const end = (w: World) => w.hooks['session.end']!(w.$, { reason: 'other', sessionId: SESSION }, async () => 'beneath')
const status = (w: World) =>
  w.hooks['ui.render']!(w.$, { component: 'StatusLine', props: { text: 'base' } }, async (e: unknown) => (e as { props: { text: string } }).props.text)
const command = async (w: World, args: string) =>
  ((await w.hooks['command.run']!(w.$, { command: 'agent-keepalive', args }, async () => ({ text: 'beneath' }))) as { text: string }).text
const tool = async (w: World, action: string) => {
  const next = Object.assign(async () => undefined, { signal: { aborted: false } })
  return ((await w.hooks['tool.run']!(w.$, { action }, next)) as { result: string }).result
}
const yes = (w: World) => w.hooks['prompt.submit']!(w.$, { text: 'yes', origin: { kind: 'composer' } }, async () => ({ text: 'yes' }))
async function audit(w: World) {
  await command(w, 'optimize')
  await tool(w, 'look')
  await yes(w)
  return tool(w, 'analyze')
}

// the counts of a helper's requests before its return.
const counts = (read: number, write: number, input: number) =>
  ({ model: OPUS, input_tokens: input, output_tokens: 5, cache_read_input_tokens: read, cache_creation_input_tokens: write })
const BEFORE = counts(100_000, 40_000, 10)
// helper-a with the numbers that the list gives of it.
const counted = () => ({ ...row('helper-a'), tokenCount: 99_900, usage: [BEFORE] })
async function helperEnds(w: World) {
  const result = await w.hooks['turn.complete']!(w.$, { agentId: 'helper-a' }, async () => 'beneath')
  await settle()
  return result
}
const returns = (w: World) =>
  (w.files.get(LOG) ?? '')
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as { event: string; kept?: string })
    .filter(one => one.event === 'return')
    .map(one => one.kept)

// a session from its start through the tick at which helper-a is due, and the
// status line after it.
async function run(w: World) {
  expect(await start(w)).toBe('beneath')
  await tickAt(w, 5_000)
  await tickAt(w, 270_000)
  return status(w)
}
const logged = (w: World) =>
  (w.files.get(LOG) ?? '')
    .split('\n')
    .filter(line => line !== '')
    .map(line => (JSON.parse(line) as { event: string; outcome?: string; reason?: string }))
    .map(one => one.outcome ?? one.reason ?? one.event)

// -- the version, first: see the top of this file --

test('$.session.version and $.ui.toast missing: the plugin does nothing, and every hook passes on', async () => {
  const w = world('session.version', 'ui.toast')
  expect(await run(w)).toBe('base')
  expect(await command(w, 'reminder')).toBe('beneath')
  expect(await end(w)).toBe('beneath')
  expect([w.pings, w.files.size, w.store.size, w.state.version]).toEqual([[], 0, 0, 0])
})

// before any start that comes through: a start that fails keeps the state of the
// last one that did not, and the switch would work on that.
test('$.clock.now missing, with stored observations: `off` and `on` do what they say', async () => {
  const w = world('clock.now')
  w.store.set('calibration-from', LEARNED)
  await start(w)
  expect(await command(w, 'off')).toBe(SWITCH_TEXTS.OFF)
  expect((w.state.value as { pingsOff?: boolean }).pingsOff).toBe(true)
  expect(await command(w, 'on')).toBe(SWITCH_TEXTS.ON)
  expect((w.state.value as { pingsOff?: boolean }).pingsOff).toBeUndefined()
})

// -- a call that a ping needs: no ping beyond its limits. before the first
// test with a warm helper: a start that fails keeps the state of the last
// one that did not --

for (const missing of ['state.get', 'state.set', 'session.id', 'session', 'agent.list', 'clock.now', 'clock.every', 'clock']) {
  test(`$.${missing} missing: no ping, and no hook fails`, async () => {
    const w = world(missing)
    expect(await run(w)).toBe('base')
    await tickAt(w, 280_000)
    expect(await command(w, 'reminder')).not.toBe('')
    for (const word of ['off', 'on', 'on', 'off now']) expect(await command(w, word)).not.toBe('')
    expect(await end(w)).toBe('beneath')
    expect(w.pings).toEqual([])
  })
}

test('$.model.complete missing: nothing is sent, and the ping counts as refused', async () => {
  const w = world('model.complete')
  expect(await run(w)).toBe('base')
  expect(logged(w)).toEqual(['refused'])
  expect(w.pings).toEqual([])
})

test('$.clock.now missing: `off` and `on` do what they say, and the mark waits for the next drawing', async () => {
  const w = world('clock.now')
  await start(w)
  expect(await command(w, 'off')).toBe(SWITCH_TEXTS.OFF)
  expect((w.state.value as { pingsOff?: boolean }).pingsOff).toBe(true)
  expect(await command(w, 'on')).toBe(SWITCH_TEXTS.ON)
  expect((w.state.value as { pingsOff?: boolean }).pingsOff).toBeUndefined()
})

test('$.clock.now missing: the reminder command and a look say that they could not', async () => {
  const w = world('clock.now')
  await start(w)
  expect(await command(w, 'reminder')).toBe(REMINDER_TEXTS.NOT_READ)
  expect(await command(w, 'reminder 7')).toBe(REMINDER_TEXTS.NOT_SAVED)
  await command(w, 'optimize')
  expect(await tool(w, 'look')).toBe(TEXTS.FAILED)
  expect(w.store.has('reminder')).toBe(false)
})

test('$.agent.list missing at the end of a helper: its wait is not measured', async () => {
  const w = world()
  w.$.agent!.list = async () => [counted()]
  await run(w)
  delete w.$.agent!.list
  expect(await helperEnds(w)).toBe('beneath')
  expect(returns(w)).toEqual(['unknown'])
})

test('$.clock.now missing at the end of a helper: the hook returns, and its wait is `unknown` once the clock answers', async () => {
  const w = world()
  w.$.agent!.list = async () => [counted()]
  await run(w)
  const now = w.$.clock!.now
  delete w.$.clock!.now
  expect(await helperEnds(w)).toBe('beneath')
  expect(returns(w)).toEqual([])
  w.$.clock!.now = now
  w.$.agent!.list = async () => []
  await tickAt(w, 280_000)
  await tickAt(w, 285_000)
  expect(returns(w)).toEqual(['unknown'])
})

test("$.clock.now missing at the session's end: the hook returns, and only the line of a wait that is still on is lost", async () => {
  const w = world()
  w.$.agent!.list = async () => [counted()]
  await run(w)
  delete w.$.clock!.now
  expect(await end(w)).toBe('beneath')
  expect(returns(w)).toEqual([])
  expect(logged(w)).toEqual(['reused'])
})

test('$.clock.now missing: `metrics` says that it could not read', async () => {
  const w = world()
  await run(w)
  delete w.$.clock!.now
  expect(await command(w, 'metrics')).toBe(METRICS_TEXTS.NOT_READ)
})

// -- every call there --

test('with every call there, the helper is pinged, warm and logged', async () => {
  const w = world()
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
  expect(logged(w)).toEqual(['reused'])
  expect(await end(w)).toBe('beneath')
})

// -- an answer of another shape that the kit refuses to pass on --

test('$.store.set answers in another shape: the reminder command says that nothing was saved', async () => {
  const w = world()
  w.$.store!.set = async () => 7
  await run(w)
  expect(await command(w, 'reminder 7')).toBe(REMINDER_TEXTS.NOT_SAVED)
  expect(w.pings).toEqual(PINGED)
})

for (const [name, answer] of [['nothing', undefined], ['a number', 7]] as const) {
  test(`$.settings.read answers ${name}: the settings answer still comes`, async () => {
    const w = world()
    w.$.settings!.read = async () => answer
    await run(w)
    expect(await tool(w, 'settings')).not.toBe(TEXTS.FAILED)
    expect(w.pings).toEqual(PINGED)
  })
}

test('$.fs.read answers no bytes: the audit says that it failed, and the helper is pinged', async () => {
  const w = world()
  w.$.fs!.read = async () => 7
  w.files.set(`${PROJECTS}/p/s.jsonl`, '{}\n')
  await run(w)
  expect(await audit(w)).toBe(TEXTS.FAILED)
  expect(w.pings).toEqual(PINGED)
})

// -- a call that is not waited for, and answers a promise that rejects: the kit
// fails the test on a rejection that nothing handles --

const rejects = async () => {
  throw new Error('refused in the test')
}

test('$.ui.invalidate answers a promise that rejects: the helper is pinged, and nothing is left unhandled', async () => {
  const w = world()
  w.$.ui!.invalidate = rejects
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
})

test('$.ui.toast answers a promise that rejects, at a failed write: the helper is pinged, and nothing is left unhandled', async () => {
  const w = world()
  w.$.fs!.write = rejects
  w.$.ui!.toast = rejects
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
})

// a timer whose cancel rejects, once it has cancelled.
function cancelRejects(w: World) {
  const every = w.$.clock!.every as (ms: number, fn: () => void) => { cancel: () => void }
  w.$.clock!.every = (ms: number, fn: () => void) => {
    const timer = every(ms, fn)
    return {
      cancel: async () => {
        timer.cancel()
        await rejects()
      },
    }
  }
}

test('$.clock.every answers a timer whose cancel rejects: a second session start goes on, and nothing is left unhandled', async () => {
  const w = world()
  cancelRejects(w)
  await start(w)
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
})

test('$.clock.every answers a timer whose cancel rejects: a copy that another one replaced stops, and nothing is left unhandled', async () => {
  const w = world()
  cancelRejects(w)
  await start(w)
  w.$.state!.set = async () => ({ isSet: false, version: 9 })
  await tickAt(w, 5_000)
  expect(w.timers.size).toBe(0)
  await tickAt(w, 270_000)
  expect(w.pings).toEqual([])
})

test('$.clock.every answers a promise that rejects for its timer: the helper is pinged, and nothing is left unhandled', async () => {
  const w = world()
  // with a cancel, so that the starts after it are not held up by this timer.
  w.odd = { answer: Object.assign(rejects(), { cancel: () => undefined }) }
  await start(w)
  await run(w)
  expect(w.pings).toEqual(PINGED)
})

// -- any other call: only what it serves is lost --

test('$.session.root missing: the helper is pinged, in no known project', async () => {
  const w = world('session.root')
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
})

test('$.store missing: the helper is pinged, and the reminder command says that nothing was saved', async () => {
  const w = world('store')
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
  expect(await command(w, 'reminder 7')).toBe(REMINDER_TEXTS.NOT_SAVED)
})

test('$.store.set missing: the helper is pinged', async () => {
  const w = world('store.set')
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
})

test('$.process.hookEnv missing: the helper is pinged, and only the log is lost', async () => {
  const w = world('process.hookEnv')
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
  expect(w.files.size).toBe(0)
})

test('$.process.hookEnv missing: an audit gives its report, with no file of numbers', async () => {
  const w = world('process.hookEnv')
  await start(w)
  const report = await audit(w)
  expect(report).toContain('It could not be written.')
  expect(w.files.size).toBe(0)
})

test('$.env.get missing: the settings answer names what was not read, and the helper is pinged', async () => {
  const w = world('env.get')
  await run(w)
  expect(await tool(w, 'settings')).toContain('Could not be read, and counted as not set: the environment variable FORCE_PROMPT_CACHING_5M')
  await command(w, 'optimize')
  expect(await tool(w, 'look')).toBe(TEXTS.NO_FOLDER)
  expect(w.pings).toEqual(PINGED)
})

test('$.settings.read missing: the settings answer names the sources that were not read', async () => {
  const w = world('settings.read')
  await run(w)
  expect(await tool(w, 'settings')).toContain('Could not be read, and counted as not set: ')
  expect(w.pings).toEqual(PINGED)
})

test('$.clock.sleep missing: the settings answer comes without the wait', async () => {
  const w = world('clock.sleep')
  await run(w)
  expect(await tool(w, 'settings')).not.toBe(TEXTS.FAILED)
  expect(w.pings).toEqual(PINGED)
})

test('$.tool.register missing: the command goes on, and the helper is pinged', async () => {
  const w = world('tool.register')
  await run(w)
  expect(await command(w, 'optimize')).toBe('beneath')
  expect(w.pings).toEqual(PINGED)
})

test('$.ui.invalidate missing: the helper is pinged, and the next drawing has the mark', async () => {
  const w = world('ui.invalidate')
  expect(await run(w)).toBe('base ♨️1')
  expect(logged(w)).toEqual(['reused'])
})

test('$.ui.toast missing: no pop-up for the reminder or for a failed write, and the helper is pinged', async () => {
  const w = world('ui.toast')
  w.$.fs!.write = async () => {
    throw new Error('no write in the test')
  }
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
})

test('$.fs.read missing: the helper is pinged, and the log keeps the last lines written', async () => {
  const w = world('fs.read')
  await run(w)
  expect(w.pings).toEqual(PINGED)
  expect(logged(w)).toEqual(['reused'])
})

test('$.fs.write missing: the helper is pinged, and only the log is lost', async () => {
  const w = world('fs.write')
  expect(await run(w)).toBe('base ♨️1')
  expect(w.pings).toEqual(PINGED)
  expect(w.files.size).toBe(0)
})

test('$.fs.list missing: the helper is pinged, and only the audit is lost', async () => {
  const w = world('fs.list')
  await run(w)
  expect(w.pings).toEqual(PINGED)
  await command(w, 'optimize')
  expect(await tool(w, 'look')).toBe(TEXTS.FAILED)
})

test('$.fs.remove missing: old logs stay, and the helper is pinged', async () => {
  const w = world('fs.remove')
  w.now = T0 + 40 * 86_400_000
  w.files.set(`${DATA}/logs/old.jsonl`, 'old\n')
  await start(w)
  expect(w.files.get(`${DATA}/logs/old.jsonl`)).toBe('old\n')
  await run(w)
  expect(w.pings).toEqual(PINGED)
})

test('$.fs.read missing: an audit counts the logs that it cannot read', async () => {
  const w = world('fs.read')
  w.files.set(`${PROJECTS}/p/s.jsonl`, '{}\n')
  await start(w)
  const report = await audit(w)
  expect(report).toContain('- What could not be read:')
})

for (const missing of ['fs.exists', 'fs.list']) {
  test(`$.${missing} missing: \`metrics\` says that it could not read, and the helper is pinged`, async () => {
    const w = world(missing)
    await run(w)
    expect(await command(w, 'metrics')).toBe(METRICS_TEXTS.NOT_READ)
    expect(w.pings).toEqual(PINGED)
  })
}

test('$.fs.read missing: `metrics` says that the log could not be read', async () => {
  const w = world('fs.read')
  await run(w)
  expect(await command(w, 'metrics')).toContain('This session:\nThe log could not be read')
})

test('$.process.hookEnv missing: `metrics` says that no log is kept', async () => {
  const w = world('process.hookEnv')
  await run(w)
  expect(await command(w, 'metrics')).toBe(METRICS_TEXTS.NO_LOG)
})

test("$.fs.write missing at the session's end: the hook returns, and only the lines are lost", async () => {
  const w = world('fs.write')
  w.$.agent!.list = async () => [counted()]
  await run(w)
  expect(await end(w)).toBe('beneath')
  expect(w.pings).toEqual(PINGED)
  expect(w.files.size).toBe(0)
})

test('$.session.id missing after the start: `metrics` still answers', async () => {
  const w = world()
  await run(w)
  delete w.$.session!.id
  expect(await command(w, 'metrics')).toContain('Pings were sent, and no wait that had one is measured yet.')
})

// -- an answer of another shape from the session's state --

// a state that takes a write on the version that stands, alone, and answers it
// with what `answerOf` makes of the new version, `step` above the old one.
function stateThatAnswers(w: World, step: number, answerOf: (version: number) => unknown) {
  const refused: unknown[] = []
  w.$.state!.set = async (_key: unknown, value: unknown, options?: { ifVersion?: unknown }) => {
    if (options?.ifVersion !== w.state.version) {
      refused.push(options?.ifVersion)
      return { isSet: false, version: w.state.version }
    }
    w.state = { value: JSON.parse(JSON.stringify(value)), version: w.state.version + step }
    return answerOf(w.state.version)
  }
  return refused
}

for (const [name, step, answerOf] of [
  ['nothing', 1, () => undefined],
  ['null', 1, () => null],
  ['no version', 1, () => ({ isSet: true })],
  ['a version far above the last one', 10, (version: number) => ({ isSet: true, version })],
] as const) {
  test(`$.state.set answers ${name}: each write is on the version that stands, and the helper is pinged again`, async () => {
    const w = world()
    const refused = stateThatAnswers(w, step, answerOf)
    await run(w)
    await tickAt(w, 540_000)
    expect(refused).toEqual([])
    expect(w.pings).toEqual(['helper-a', 'helper-a'])
  })
}

test('$.state.set answers that it took nothing, and no state stands: `off` says that it was not saved', async () => {
  const w = world()
  await run(w)
  w.$.state!.get = async () => ({ value: undefined, version: 9 })
  // a write after many refusals is taken, so that a command that does not give up still ends.
  let writes = 0
  w.$.state!.set = async () => ({ isSet: ++writes > 20, version: 9 })
  expect(await command(w, 'off')).toBe(SWITCH_TEXTS.OFF_NOT_SAVED)
})

// -- an engine that is slow to write: the harness's own answers at once --

test('`metrics` typed while a line is being written counts that line', async () => {
  const w = world()
  let open = () => {}
  const opened = new Promise<void>(resolve => (open = resolve))
  w.$.fs!.write = async (path: string, text: string) => {
    await opened
    w.files.set(path, text)
  }
  await run(w)
  expect(w.files.size).toBe(0)
  const answered = command(w, 'metrics')
  await settle()
  open()
  expect(await answered).toContain('Pings were sent, and no wait that had one is measured yet.')
})

// -- last: a timer that cannot be cancelled stays with the module --

for (const [name, answer] of [['nothing', undefined], ['an object with no cancel', {}]] as const) {
  test(`$.clock.every answers ${name} for its timer: a second session start fails no hook, and no ping is doubled`, async () => {
    const w = world()
    w.odd = { answer }
    await start(w)
    await run(w)
    await tickAt(w, 275_000)
    expect(w.pings).toEqual(PINGED)
  })
}

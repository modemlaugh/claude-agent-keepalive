// shared by the tests/optimize-engine-*.test.ts files: what the optimize
// command needs of the engine beneath the plugin, on top of engine-harness.ts:
// a file system in memory with folders, times, bytes and ranges, the
// environment, the settings, the tool's registration, and a record of every
// call. every log is made up, and stands in memory only.
import type { Engine, Plugin } from 'claude-code/testing'
import type { On, PromptOrigin } from 'claude-code'
import { TEXTS } from '../hooks/core/optimize'
import { DATA, PLUGIN, T0, session } from './engine-harness'
import type { Options, World } from './engine-harness'
import { bytesOf, row } from './optimize-fixtures'
import type { RowOver } from './optimize-fixtures'

export { TEXTS }
export const NOW = Date.parse('2026-12-22T12:00:00.000Z')
export const DAY = 86_400_000
export const HOME = '/home/u'
export const ROOT = `${HOME}/.claude/projects`
export const TOOL_NAME = 'mcp__agent-keepalive__optimize'
/** the file of numbers */
export const FILE = `${DATA}/audit.jsonl`

type Source = 'policy' | 'flag' | 'local' | 'project' | 'user'
type Input = Record<string, unknown>
export type Seen = { event: string; plugin: string; input: Input }

/** calls that wait until the test opens the gate */
export type Gate = {
  wait: () => Promise<void>
  open: () => void
  /** how many calls came to it */
  count: number
  /** resolves when the first call has come */
  reached: Promise<void>
}

export function gate(): Gate {
  let open = () => {}
  let reach = () => {}
  const opened = new Promise<void>((resolve) => (open = resolve))
  const reached = new Promise<void>((resolve) => (reach = resolve))
  const made: Gate = {
    count: 0,
    open: () => open(),
    reached,
    wait: () => {
      made.count += 1
      reach()
      return opened
    },
  }
  return made
}

export type Optimize = {
  /** the pings' part of the world: the state, the store, the writes, the toasts */
  w: World
  files: Map<string, { bytes: Uint8Array; mtimeMs: number }>
  /** links, to files and to folders, by path */
  links: Set<string>
  env: Record<string, string | undefined>
  settings: Partial<Record<Source, Input>>
  /** every call that came through the engine, with who made it, oldest first */
  heard: Seen[]
  /** the tool's registrations */
  registered: unknown[]
  /** each command and each prompt as it reached the engine */
  commands: Input[]
  prompts: Input[]
  promptAnswer?: { drop: string }
  /** whether a call of the plugin's fails: by the event's name and its input */
  fails: (event: string, input: Input) => boolean
  /** raised at each write of the reminder's value, before the store checks its version */
  onReminderWrite?: () => void
  /** what each call of the store for the reminder's value waits for */
  holdReminder?: (event: string) => Promise<void> | undefined
  /** while set, a read of the reminder's value is answered without its version */
  isUnversioned?: boolean
  /** what a wait of the plugin on the clock waits for: it ends at once when nothing is set */
  holdSleep?: () => Promise<void>
  /** what the engine's answer with the hooks' environment waits for */
  holdEnv?: () => Promise<void>
  /** what each write of a file waits for */
  holdWrite?: () => Promise<void>
  /** while set, what each read or listing waits for */
  holdRead?: (input: Input) => Promise<void> | undefined
  holdList?: (input: Input) => Promise<void> | undefined
  /** while set, what the engine answers to each listing */
  listing?: unknown
  holdPrompt?: () => Promise<void>
  /** while set, a prompt fails beneath the plugin */
  isPromptLost?: boolean
  /** what each read of the settings waits for */
  holdSettings?: () => Promise<void>
  /** what `stopper` waits for: true, and it stops the call */
  stop: Promise<boolean>
}

/** what every failure says: no answer of the tool may hold it */
export const ERROR_WORDS = 'MARK-err: EACCES, the test refuses this'

// the compiler's library does not have it yet
const toBase64 = (bytes: Uint8Array): string => (bytes as unknown as { toBase64: () => string }).toBase64()

/** the entries of a folder, or null when there is no such folder */
function entriesOf(o: Optimize, folder: string) {
  const found = new Map<string, Input>()
  for (const path of [...o.files.keys(), ...o.links]) {
    if (!path.startsWith(`${folder}/`)) continue
    const rest = path.slice(folder.length + 1)
    const name = rest.split('/')[0]!
    const file = o.files.get(path)
    if (rest !== name) found.set(name, { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
    else if (file === undefined) found.set(name, { name, kind: 'other', size: 0, mtimeMs: 0, isLink: true })
    else found.set(name, { name, kind: 'file', size: file.bytes.length, mtimeMs: file.mtimeMs, isLink: false })
  }
  return found.size === 0 ? null : [...found.values()]
}

/** the engine beneath the plugin, with the clock at NOW, and the session's start */
export async function optimize($: Engine, on: On, options: Options = {}): Promise<Optimize> {
  const o = {
    files: new Map(),
    links: new Set(),
    env: { HOME },
    settings: {},
    heard: [],
    registered: [],
    commands: [],
    prompts: [],
    fails: () => false,
    stop: Promise.resolve(false),
  } as unknown as Optimize
  const refused = { deny: ERROR_WORDS }
  on('*', async (_$, e, next) => {
    if (next.event === 'process.hookEnv') await o.holdEnv?.()
    o.heard.push({ event: next.event, plugin: next.origin.plugin, input: { ...(e as Input) } })
    if (next.event === 'clock.sleep') {
      await o.holdSleep?.()
      return (o.fails('clock.sleep', e as Input) ? refused : { value: undefined }) as never
    }
    if ((e as Input).key === 'reminder') {
      await o.holdReminder?.(next.event)
      if (next.event === 'store.set') o.onReminderWrite?.()
      if (next.event === 'store.get' && o.isUnversioned) return { value: undefined } as never
    }
    if (['store.get', 'store.set', 'process.hookEnv', 'ui.toast'].includes(next.event) && o.fails(next.event, e as Input)) return refused as never
    return next(e)
  })
  on('fs.list', async (_$, e) => {
    await o.holdList?.(e as unknown as Input)
    if (o.listing !== undefined) return { value: o.listing } as never
    const entries = o.fails('fs.list', e as unknown as Input) ? null : entriesOf(o, e.path)
    return (entries === null ? refused : { value: entries }) as never
  })
  on('fs.read', async (_$, e) => {
    const input = e as unknown as { path: string; as?: string; offset?: number; length?: number }
    await o.holdRead?.(input)
    const file = o.files.get(e.path)
    if (file === undefined || o.fails('fs.read', input)) return refused as never
    const from = input.offset ?? 0
    const bytes = file.bytes.subarray(from, input.length === undefined ? undefined : from + input.length)
    return { value: input.as === 'bytes' ? { base64: toBase64(bytes) } : new TextDecoder().decode(bytes) } as never
  })
  // without an answer the first removal throws, and a cleanup ends there
  on('fs.remove', async () => ({ value: undefined }))
  // only `stopper` asks: see there.
  on('fs.exists', async () => ({ value: await o.stop }))
  on('env.get', (_$, e) => (o.fails('env.get', e as unknown as Input) ? refused : { value: o.env[e.name] }) as never)
  on('settings.read', async (_$, e) => {
    await o.holdSettings?.()
    const source = (e as { source?: Source }).source
    return (o.fails('settings.read', e as unknown as Input) ? refused : { value: (source && o.settings[source]) ?? {} }) as never
  })
  on('tool.register', (_$, e) => {
    if (o.fails('tool.register', e as unknown as Input)) return refused as never
    o.registered.push(JSON.parse(JSON.stringify(e)))
    return { value: { tool: TOOL_NAME } } as never
  })
  on('command.run', (_$, e) => {
    o.commands.push({ ...(e as unknown as Input) })
    return { text: 'the command ran' } as never
  })
  on('prompt.submit', async (_$, e, next) => {
    o.prompts.push({ ...(e as unknown as Input) })
    // nothing stands beneath this hook, so passing the prompt on fails
    if (o.isPromptLost) return next(e)
    await o.holdPrompt?.()
    return (o.promptAnswer ?? { text: e.text }) as never
  })
  on('fs.write', async (_$, e) => {
    await o.holdWrite?.()
    // the engine takes no more in one write
    const isTooLarge = new TextEncoder().encode(e.text).length > 4_194_304
    if (isTooLarge || o.fails('fs.write', e as unknown as Input)) return refused as never
    o.files.set(e.path, { bytes: bytesOf(e.text), mtimeMs: NOW })
    o.w.files.set(e.path, e.text)
    o.w.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  const own = ['fs.read', 'fs.list', 'fs.exists', 'env.get', 'fs.write']
  const others = ((event: string, ...rest: unknown[]) => {
    if (!own.includes(event)) return Reflect.apply(on, undefined, [event, ...rest])
  }) as unknown as On
  o.w = await session($, others, options)
  // the clock stands, so the pings' ticks make no call.
  o.w.clockShift = NOW - T0
  return o
}

// -- the calls a test raises --

export const command = ($: Engine, args = 'optimize', name = PLUGIN) =>
  $.command.run({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

export const prompt = ($: Engine, kind = 'composer', over: Input = {}) =>
  $.prompt.submit({ text: 'yes', wait: false, origin: { kind } as PromptOrigin, ...over })

/** what the tool answers. a call that rejects fails the test */
export async function call($: Engine, input: Input): Promise<string> {
  const answer = await $.tool.call({ tool: TOOL_NAME, ...input } as Parameters<Engine['tool']['call']>[0])
  return (answer as { result?: unknown }).result as string
}

export const look = ($: Engine, days?: unknown) => call($, days === undefined ? { action: 'look' } : { action: 'look', days })
export const analyze = ($: Engine) => call($, { action: 'analyze' })

/** the whole way to a report: the command, a look, a person's yes */
export async function report($: Engine, days?: unknown): Promise<string> {
  await command($)
  await look($, days)
  await prompt($)
  return analyze($)
}

// -- what the plugin did --

/** the plugin's calls. `ui.resolve` is the kit's own, for each component as the plugin loads */
export const seen = (o: Optimize): Seen[] => o.heard.filter((one) => one.plugin === PLUGIN && one.event !== 'ui.resolve')
export const seenOf = (o: Optimize, event: string): Input[] =>
  seen(o).flatMap((one) => (one.event === event ? [one.input] : []))
/** the logs that were opened, one entry for each range */
export const opened = (o: Optimize): string[] =>
  seenOf(o, 'fs.read').flatMap(({ path }) => (String(path).includes('/projects/') ? [String(path)] : []))
/** the folders that were listed, but for that of the plugin's own logs, which each session's start cleans up */
export const listed = (o: Optimize): string[] =>
  seenOf(o, 'fs.list').flatMap(({ path }) => (path === `${DATA}/logs` ? [] : [String(path)]))
/** the writes of the reminder's value that the plugin tried */
export const reminderWrites = (o: Optimize): Input[] => seenOf(o, 'store.set').filter(({ key }) => key === 'reminder')
/** the text of the file of numbers, or undefined */
export const written = (o: Optimize): string | undefined => o.w.files.get(FILE)
/** the writes of the file of numbers */
export const audits = (o: Optimize) => o.w.writes.filter(({ path }) => path === FILE)

// -- the logs --

/** a log below `projects/`: its lines, each with a newline */
export function log(o: Optimize, path: string, lines: readonly string[], mtimeMs = NOW - DAY): Uint8Array {
  const bytes = bytesOf(lines.map((line) => `${line}\n`).join(''))
  o.files.set(`${ROOT}/${path}`, { bytes, mtimeMs })
  return bytes
}

let ids = 0
/** a row of a headless run, with an id of its own */
export const headless = (at: number, folder: string, over: RowOver = {}) =>
  row(`m${++ids}`, at, { entrypoint: 'sdk-cli', cwd: folder, w: 100_000, ...over })

/** two folders that are better on five minutes, so that a third one, better on one hour, is named as an exception */
export function twoShort(o: Optimize) {
  log(o, 'u1/s.jsonl', [headless(0, '/p/u1')])
  log(o, 'u2/s.jsonl', [headless(0, '/p/u2')])
}
/** the lines of a run that lost its cache once: better on one hour */
export const lossy = (folder: string, over: RowOver = {}) => [headless(0, folder, over), headless(600, folder, over)]

/** the line of the report that says what could not be read */
export const couldNotRead = (text: string) => text.split('\n').find((line) => line.startsWith('- What could not be read:'))

/** the cells of a row of the report's table */
export const cells = (text: string, kind: string): string[] =>
  text.split('\n').find((line) => line.startsWith(`| ${kind} |`))?.split('|').slice(1, -1).map((cell) => cell.trim()) ?? []

// -- a call that is stopped --

/**
 * an inline plugin above the tested one. it lets each call of the tool start,
 * then asks the test (`o.stop`) whether to stop it. to stop it, it answers by
 * itself, and the engine aborts the signal beneath, as for a person's interrupt.
 * the plugin's late answer goes to `$.ui.log`. the kit takes the source of
 * `register`, so it is a method and uses nothing of this file.
 */
export const stopper: Plugin = {
  name: 'stopper',
  // above the tested plugin, which answers and calls nothing beneath
  tier: 'prepend',
  register(on) {
    on('tool.run', { tool: 'mcp__agent-keepalive__optimize' }, async ($, e, next) => {
      const running = next(e)
      if (!(await $.fs.exists('/stop'))) return running
      void running.then((answer) => $.ui.log(`late: ${String((answer as { result?: unknown }).result)}`))
      return { result: 'stopped from above' }
    })
  },
}

/**
 * starts a call, stops it once the gate has its first caller, then opens the
 * gate. needs `stopper`. returns what the caller of the call got, and how many
 * calls had come to the gate before it was opened.
 */
export async function interrupt(o: Optimize, held: Gate, start: () => Promise<string>) {
  let stop = (_: boolean) => {}
  o.stop = new Promise((resolve) => (stop = resolve))
  const running = start()
  await held.reached
  await o.w.clock.settle()
  const count = held.count
  stop(true)
  await o.w.clock.settle()
  held.open()
  const answer = await running
  await o.w.clock.settle()
  o.stop = Promise.resolve(false)
  return { answer, count }
}

/** the plugin's answers to the calls that were stopped */
export const late = (o: Optimize): unknown[] =>
  o.heard.flatMap((one) => (one.plugin === 'stopper' && one.event === 'ui.log' ? [one.input] : []))

/**
 * an inline plugin above the tested one, that says how the plugin's hook on each
 * call of the tool ended: `returned`, or `caught` when it threw.
 */
export const watcher: Plugin = {
  name: 'watcher',
  tier: 'prepend',
  register(on) {
    on('tool.run', { tool: 'mcp__agent-keepalive__optimize' }, async ($, e, next) => {
      const answer = await next(e)
      $.ui.log(next.trace.map((link) => `${link.plugin}: ${link.outcome}`).join(', '))
      return answer
    })
  },
}
export const endings = (o: Optimize): unknown[] =>
  o.heard.flatMap((one) => (one.plugin === 'watcher' && one.event === 'ui.log' ? [one.input.text] : []))

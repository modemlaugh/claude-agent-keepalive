// shared by the tests/engine-*.test.ts files: the engine beneath the plugin,
// as hooks of the test's own, and the calls a test raises as the engine does.
// docs/design.md is the specification these tests pin.
import { mock, test } from 'claude-code/testing'
import type { Engine, MockClock, TestOptions } from 'claude-code/testing'
import type { AgentInfo, AgentStatus, On } from 'claude-code'
import type { Calibration, CoreState, LogRecord, Usage } from '../types'

export const PLUGIN = 'agent-keepalive'
export const SESSION = 'session-1'
// the plugin's data folder, as $.process.hookEnv() gives it, and the session's
// log in it.
export const DATA = '/data/plugins/agent-keepalive'
export const LOG = `${DATA}/logs/${SESSION}.jsonl`
export const OPUS = 'claude-opus-5-5'
// the moment each test's helpers made their last request, and the session's
// start: the plugin's ticks come every 5 s from here.
export const T0 = 1_000_000
export const SECOND = 1_000
// the engine's nesting limit, as $.agent.limits() gives it.
export const DEPTH = 3
// the time limit of a test that runs through two pings or more.
export const LONG = 20_000

// a ping that read 99% of a 100,000-token prefix: reused. its cost at the read
// price of opus-5-5 (0.05) is 6125.
export const REUSED: Usage = {
  input_tokens: 500,
  output_tokens: 10,
  cache_read_input_tokens: 99_000,
  cache_creation_input_tokens: 500,
}
// a ping that read half of it and wrote 1%: partly, with a small write.
export const HALF: Usage = {
  input_tokens: 49_000,
  output_tokens: 10,
  cache_read_input_tokens: 50_000,
  cache_creation_input_tokens: 1_000,
}
// a ping that read nothing and wrote it all: rewritten. its cost is 125005.
export const ZERO_READ: Usage = {
  input_tokens: 0,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 100_000,
}
// what a call that failed cost.
export const NO_USAGE: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

// the engine's type for an agent can gain required members from one version
// to the next. each fixture is checked against the members it holds, then
// taken as the engine's whole type, so a new member does not break it.
type AgentFixture = Pick<
  AgentInfo,
  | 'id' | 'description' | 'type' | 'status' | 'parentId' | 'spawnedBy' | 'kind' | 'taskStatus' | 'label'
  | 'startTime' | 'cwd' | 'model' | 'tokenCount' | 'tokenSamples' | 'lastRequest' | 'hasRow'
>

export type Row = {
  status?: AgentStatus
  // the last request's start; none: the agent made no request yet.
  at?: number | null
  ttl?: '5m' | '1h' | null
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  parentId?: string
  spawnedBy?: string
  type?: string
}

// one row of $.agent.list(): a helper, by default waiting on the five-minute
// cache, its last request at T0, at effort high.
export function row(id: string, { status = 'waiting', at = T0, ttl = '5m', effort = 'high', parentId, spawnedBy, type = 'general-purpose' }: Row = {}): AgentInfo {
  const isEnded = status === 'completed' || status === 'failed' || status === 'killed'
  return {
    id,
    description: `work of ${id}`,
    type,
    status,
    ...(parentId === undefined ? {} : { parentId }),
    ...(spawnedBy === undefined ? {} : { spawnedBy }),
    kind: 'local_agent',
    taskStatus: isEnded ? status : 'running',
    label: `work of ${id}`,
    startTime: T0 - 600_000,
    cwd: '/projects/demo',
    model: OPUS,
    tokenCount: 100_000,
    tokenSamples: [],
    ...(at === null ? {} : { lastRequest: { at, model: OPUS, effort, ...(ttl === null ? {} : { cacheTtl: ttl }) } }),
    hasRow: true,
  } satisfies AgentFixture as AgentInfo
}

// how the engine beneath answers a ping's call: with a value, or with a throw,
// which the plugin sees as a rejection. `afterMs`: so long after the call, on
// the mocked clock. 'held': when the test releases it, or never.
export type Settled = { value: unknown; afterMs?: number } | { error: Error; afterMs?: number }
export type Answer = Settled | 'held'

export const answered = (usage: Usage = REUSED, more: { model?: string; text?: string; content?: unknown[] } = {}): Settled => ({
  value: { isAnswered: true, text: 'ok', usage, ...more },
})
export const emptyReply = (usage: Usage = REUSED, more: { model?: string } = {}): Settled => ({
  value: { isAnswered: false, reason: 'empty-reply', usage, ...more },
})
export const apiError = (error = 'overloaded', usage: Usage = NO_USAGE): Settled => ({
  value: { isAnswered: false, reason: 'api-error', status: 529, error, usage },
})
export const aborted = (usage: Usage = NO_USAGE): Settled => ({ value: { isAnswered: false, reason: 'aborted', usage } })
export const thrown = (message = 'refused in the test'): Settled => ({ error: new Error(message) })
export const late = (answer: Settled, afterMs: number): Settled => ({ ...answer, afterMs })

// a ping's call as it reached the engine beneath: the whole event, and the
// helper that it names.
export type Call = { at: number; helperId: string; event: Record<string, unknown> }

export type ToolSeen = { tool: string; agentId?: string; input: Record<string, unknown> }

export type World = {
  clock: MockClock
  // moves only the clock read by the plugin; timers keep running forward.
  clockShift?: number
  // the session's agents, as $.agent.list() answers them; a test may change
  // them.
  agents: AgentInfo[]
  // the pings' calls, in order.
  calls: Call[]
  // the answers of each helper's next calls, in order; the last one repeats.
  // see answer().
  answers: Map<string, Answer[]>
  // the calls that wait for release(), by helper id, oldest first.
  held: Map<string, ((answer: Settled) => void)[]>
  // the agents the plugin asked the engine to start: none, ever.
  spawns: Record<string, unknown>[]
  // the name of each engine call that the plugin made, in order, and the
  // timers it asked for (one entry for each period of a clock.every).
  engineCalls: string[]
  timers: { event: string; ms: unknown }[]
  // the tool calls that reached the engine, in order.
  tools: ToolSeen[]
  toolResult?: Record<string, unknown>
  // the files, by absolute path, and each write, in order.
  files: Map<string, string>
  writes: { path: string; text: string }[]
  // every write the plugin makes fails.
  isWriteBroken: boolean
  toasts: string[]
  // each new drawing the plugin asked for: the event it named, and the time.
  redraws: { event: unknown; at: number }[]
  isRedrawBroken: boolean
  // the plugin's store, kept between sessions, and each value set in it.
  store: Map<string, unknown>
  storeVersions: Map<string, number>
  storeSets: { key: string; value: unknown }[]
  // the key of each read, write and delete of the store.
  storeKeys: string[]
  // the session's state ($.state), by plugin, key and id, and each value set.
  state: Map<string, { value: unknown; version: number }>
  stateSets: { plugin: string; key: string; value: unknown }[]
  stateGets: { plugin: string; key: string }[]
  // the status line's text as it reached the engine's own drawing, last.
  statusBeneath: string | null | undefined
  // tool calls of the test's that the engine holds until the test opens
  // them: one in progress, by agent id.
  gates: Map<string, Promise<void>>
  // the session id $.session.id() answers; a test may change it, as a /clear
  // does.
  sessionId: string
  // The project root, and callbacks for the tick read-order checks.
  project: string
  isRootBroken: boolean
  // awaited before the read is answered, when it returns a promise.
  onRoot?: () => void | Promise<void>
  onSessionId?: () => Promise<void>
  onStoreGet?: () => void
  // $.session.id() fails while this is set.
  isSessionIdBroken: boolean
  // the plugin's writes of $.state that the engine refused (a version that
  // another write beat), in order.
  stateRefusals: { plugin: string; key: string }[]
  // called each time the plugin reads the agent list, before the list is
  // answered: a test can raise something at that moment.
  onList?: () => void
  // awaited before a state read is answered.
  onStateGet?: (e: { plugin: string; key: string }) => Promise<void>
  // every write of $.state fails: the engine does not take it.
  isStateBroken: boolean
  // called at each write of $.state, before the engine checks its version: a
  // test can write the state at that moment, as another copy of the plugin.
  onStateSet?: (e: { plugin: string; key: string }) => void
  // Fault injection at the engine boundaries of detached work. onCall: a ping's
  // call reached the engine, before it is answered.
  onCall?: () => void
  // awaited before the read is answered, when it returns a promise.
  onClockNow?: () => void | Promise<void>
  onCleanup?: () => void
  // while set, each write of $.state takes this long, on the mocked clock.
  stateSetMs?: number
}

export type Options = {
  // List the supplied helpers after an empty first tick, for observation tests.
  isInteractive?: boolean
  hookEnv?: Record<string, string> | 'throws'
  helpersAfterFirstTick?: boolean
  agents?: AgentInfo[]
  // what the plugin's store holds at the start, by key.
  store?: Record<string, unknown>
  // the calibration the store holds from an earlier session, under whatever
  // key the plugin reads it by. a test about the key uses `store`.
  storedCalibration?: Calibration
  depth?: number
  // every write the plugin makes fails, from the session's start.
  isWriteBroken?: boolean
  // what a reload keeps: see acrossReload.
  kept?: Kept
  // what $.session.version() answers; 'throws': its call fails. a release that
  // is new enough when not given.
  version?: unknown
  // the session id at the start; SESSION when not given.
  sessionId?: string
  // Installed before session start, when log cleanup is launched.
  onCleanup?: () => void
}

// what a hot reload of the plugin keeps, and the test engine's own state does
// not: the session's state, the files, the plugin's store, the agents, and the
// time the reload came at (null until it came).
export type Kept = {
  state: Map<string, { value: unknown; version: number }>
  files: Map<string, string>
  store: Map<string, unknown>
  agents: AgentInfo[]
  now: number | null
}

// a hot reload of the plugin in the middle of a session, as two tests of one
// file. the kit loads the module afresh for each test and offers no reload
// within one, so the first test runs the session up to the reload, and its end
// drops the module with its timers, as a reload does. the second, named
// `name`, loads the module again on what the first left (the session's state,
// which survives a reload). the kit runs a file's tests in order. a call that
// is held when the first part ends never settles, as in a real reload.
export function acrossReload(
  name: string,
  options: TestOptions,
  before: ($: Engine, on: On, kept: Kept) => Promise<World>,
  after: ($: Engine, on: On, kept: Kept) => Promise<unknown>,
) {
  let handed: Kept | null = null
  test(`${name} (until the reload)`, options, async ($, on) => {
    const kept: Kept = { state: new Map(), files: new Map(), store: new Map(), agents: [], now: null }
    const w = await before($, on, kept)
    kept.now = w.clock.now()
    kept.agents = w.agents
    handed = kept
  })
  test(name, options, async ($, on) => {
    const kept = handed
    handed = null
    if (kept === null) throw new Error('acrossReload: the test until the reload did not finish, so nothing was kept')
    await after($, on, kept)
  })
}

const stateAt = (e: { plugin: string; key: string; id?: string }) => `${e.plugin}/${e.key}/${e.id ?? ''}`

// the engine beneath the plugin, and the session's start at T0 (or, after a
// reload, at the time the reload came).
export async function session($: Engine, on: On, options: Options = {}): Promise<World> {
  const kept = options.kept
  const isReload = kept !== undefined && kept.now !== null
  const w: World = {
    // Keep the kit's timers, and note each one; replace only its clock read
    // with the same value plus an optional failure. The kit permits one handler
    // per event.
    clock: mock.clock(((event: string, handler: (...args: unknown[]) => unknown) => {
      if (event === 'clock.now') return
      const noted = (...args: unknown[]) => {
        w.timers.push({ event, ms: (args[1] as { ms?: unknown }).ms })
        return handler(...args)
      }
      Reflect.apply(on, undefined, [event, noted])
    }) as unknown as On, { now: isReload ? (kept.now ?? T0) : T0 }),
    agents: isReload ? kept.agents : (options.agents ?? []),
    calls: [],
    answers: new Map(),
    held: new Map(),
    spawns: [],
    engineCalls: [],
    timers: [],
    tools: [],
    files: kept?.files ?? new Map(),
    writes: [],
    isWriteBroken: options.isWriteBroken ?? false,
    toasts: [],
    redraws: [],
    isRedrawBroken: false,
    store: kept?.store ?? new Map(Object.entries(options.store ?? {})),
    storeVersions: new Map(),
    storeSets: [],
    storeKeys: [],
    state: kept?.state ?? new Map(),
    stateSets: [],
    stateGets: [],
    statusBeneath: undefined,
    gates: new Map(),
    sessionId: options.sessionId ?? SESSION,
    isSessionIdBroken: false,
    project: '/projects/demo',
    isRootBroken: false,
    isStateBroken: false,
    stateRefusals: [],
    onCleanup: options.onCleanup,
  }
  if (kept !== undefined && !isReload) for (const [key, value] of Object.entries(options.store ?? {})) kept.store.set(key, value)
  const note = (event: string) => void w.engineCalls.push(event)
  on('session.version', () => {
    note('session.version')
    const version = 'version' in options ? options.version : { version: '2.1.354', base: '2.1.354' }
    if (version === 'throws') throw new Error('the version is not available in the test')
    return { value: version } as never
  })
  on('clock.now', async () => {
    note('clock.now')
    await w.onClockNow?.()
    return { value: w.clock.now() + (w.clockShift ?? 0) }
  })
  mock.env(on, {})
  on('session.id', async () => {
    note('session.id')
    await w.onSessionId?.()
    if (w.isSessionIdBroken) throw new Error('the session id is not available in the test')
    return { value: w.sessionId }
  })
  on('session.root', async () => {
    note('session.root')
    await w.onRoot?.()
    if (w.isRootBroken) throw new Error('root unavailable')
    return { value: w.project }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('process.hookEnv', () => {
    note('process.hookEnv')
    if (options.hookEnv === 'throws') throw new Error('hook environment unavailable')
    return { value: options.hookEnv ?? { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_CODE_SESSION_ID: w.sessionId } }
  })
  let isFirstList = true
  on('agent.list', () => {
    note('agent.list')
    w.onList?.()
    const delayHelpers = isFirstList && options.helpersAfterFirstTick && !isReload
    isFirstList = false
    return { value: delayHelpers ? [] : w.agents.map(one => ({ ...one })) }
  })
  on('agent.limits', () => {
    note('agent.limits')
    return { value: { concurrent: 20, depth: options.depth ?? DEPTH, isBackgroundEnabled: true } }
  })
  on('agent.spawn', (_$, e) => {
    note('agent.spawn')
    w.spawns.push({ ...(e as unknown as Record<string, unknown>) })
    return { deny: 'the test starts no agent' }
  })
  // a ping's call. the kit reads its answer from `value`, and hands a throw to
  // the plugin as a rejection. the call's own time limit is not played.
  on('model.complete', async (_$, e) => {
    note('model.complete')
    const helperId = e.from?.agentId ?? ''
    w.calls.push({ at: w.clock.now(), helperId, event: { ...(e as unknown as Record<string, unknown>) } })
    w.onCall?.()
    const next = w.answers.get(helperId) ?? [emptyReply()]
    const first = (next.length > 1 ? next.shift() : next[0]) ?? 'held'
    const settled = first !== 'held' ? first : await new Promise<Settled>(resolve => w.held.set(helperId, [...(w.held.get(helperId) ?? []), resolve]))
    if (settled.afterMs !== undefined) await w.clock.sleep(settled.afterMs)
    if ('error' in settled) throw settled.error
    return { value: settled.value } as never
  })
  // the engine running a tool: held while the test keeps its gate shut.
  on('tool.call', async (_$, e) => {
    const input = e as unknown as Record<string, unknown>
    const agentId = typeof input.agentId === 'string' ? input.agentId : undefined
    w.tools.push({ tool: e.tool, agentId, input })
    const gate = agentId === undefined ? undefined : w.gates.get(agentId)
    if (gate !== undefined) await gate
    return (w.toolResult ?? { result: 'ok-from-beneath' }) as never
  })
  on('ui.toast', (_$, e) => {
    note('ui.toast')
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.invalidate', (_$, e) => {
    note('ui.invalidate')
    if (w.isRedrawBroken) throw new Error('no new drawing in the test')
    w.redraws.push({ event: (e as { event?: unknown }).event, at: w.clock.now() })
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.render', { component: 'StatusLine' }, (_$, e, next) => {
    w.statusBeneath = e.props.text
    return next(e)
  })
  on('fs.write', (_$, e) => {
    note('fs.write')
    if (w.isWriteBroken) return { deny: 'EACCES: permission denied in the test' }
    w.files.set(e.path, e.text)
    w.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('fs.read', (_$, e) => {
    note('fs.read')
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${e.path}'`)
    return { value: text }
  })
  on('fs.exists', (_$, e) => {
    note('fs.exists')
    return { value: isThere(w, e.path) }
  })
  on('fs.stat', (_$, e) => {
    note('fs.stat')
    if (!isThere(w, e.path)) throw new Error(`ENOENT: no such file or directory, stat '${e.path}'`)
    const kind = w.files.has(e.path) ? ('file' as const) : ('dir' as const)
    return { value: { kind, size: (w.files.get(e.path) ?? '').length, mtimeMs: T0, isLink: false } } as never
  })
  on('fs.list', (_$, e) => {
    note('fs.list')
    w.onCleanup?.()
    const names = new Map<string, 'file' | 'dir'>()
    for (const path of w.files.keys()) {
      if (!path.startsWith(`${e.path}/`)) continue
      const rest = path.slice(e.path.length + 1)
      const name = rest.split('/')[0] ?? rest
      names.set(name, rest === name ? 'file' : 'dir')
    }
    if (names.size === 0 && !isThere(w, e.path)) throw new Error(`ENOENT: no such file or directory, scandir '${e.path}'`)
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: T0, isLink: false })) } as never
  })
  const versions = w.storeVersions
  on('store.get', (_$, e) => {
    note('store.get')
    w.storeKeys.push(e.key)
    w.onStoreGet?.()
    const value = w.store.has(e.key) ? w.store.get(e.key) : options.storedCalibration
    return { value, ...(e.isVersioned ? { version: versions.get(e.key) ?? 0 } : {}) } as never
  })
  on('store.set', (_$, e) => {
    note('store.set')
    w.storeKeys.push(e.key)
    const held = versions.get(e.key) ?? 0
    if (e.ifVersion !== undefined && held !== e.ifVersion) return { value: { isSet: false, version: held } } as never
    versions.set(e.key, held + 1)
    const value = JSON.parse(JSON.stringify(e.value)) as unknown
    w.store.set(e.key, value)
    w.storeSets.push({ key: e.key, value })
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: held + 1 } } as never
  })
  on('store.delete', (_$, e) => {
    note('store.delete')
    w.storeKeys.push(e.key)
    w.store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => {
    note('store.keys')
    return { value: [...w.store.keys()] }
  })
  // the session's state, held here in place of the kit's own, which a test's
  // end drops; a get returns a copy of what was set.
  on('state.get', async (_$, e) => {
    note('state.get')
    w.stateGets.push({ plugin: e.plugin, key: e.key })
    await w.onStateGet?.(e)
    return { value: w.state.get(stateAt(e)) ?? { value: undefined, version: 0 } } as never
  })
  on('state.set', async (_$, e) => {
    note('state.set')
    if (w.isStateBroken) return { deny: 'the state takes no write in the test' }
    if (w.stateSetMs !== undefined) await w.clock.sleep(w.stateSetMs)
    w.onStateSet?.(e)
    const held = w.state.get(stateAt(e)) ?? { value: undefined, version: 0 }
    if (e.ifVersion !== undefined && e.ifVersion !== held.version) {
      w.stateRefusals.push({ plugin: e.plugin, key: e.key })
      return { value: { isSet: false, version: held.version } } as never
    }
    const version = held.version + 1
    const value = JSON.parse(JSON.stringify(e.value)) as unknown
    w.state.set(stateAt(e), { value, version })
    w.stateSets.push({ plugin: e.plugin, key: e.key, value })
    return { value: { isSet: true, version } } as never
  })
  await startAgain($, options.isInteractive ?? false)
  return w
}

function isThere(w: World, path: string): boolean {
  return w.files.has(path) || [...w.files.keys()].some(one => one.startsWith(`${path}/`))
}

// moves the clock to `ms` after T0, every tick on the way run in order.
export function at(w: World, ms: number): Promise<void> {
  return w.clock.set(T0 + ms)
}

// the answers of a helper's next calls, in order; the last one repeats.
export function answer(w: World, helperId: string, ...answers: Answer[]) {
  w.answers.set(helperId, answers)
}

// settles the helper's oldest held call, and lets the plugin take the answer in.
export async function release(w: World, helperId: string, settled: Settled = emptyReply()): Promise<void> {
  const resolve = w.held.get(helperId)?.shift()
  if (resolve === undefined) throw new Error(`no held call of ${helperId}`)
  resolve(settled)
  await w.clock.settle()
}

export const callsOf = (w: World, helperId: string): Call[] => w.calls.filter(one => one.helperId === helperId)

// a tool call in an agent's loop, as its model makes it (none: the session's own).
export function toolCall($: Engine, agentId: string | undefined, input: Record<string, unknown> = { tool: 'Bash', command: 'ls' }) {
  return $.tool.call({ ...input, ...(agentId === undefined ? {} : { agentId }) } as Parameters<Engine['tool']['call']>[0])
}

// the status line as the engine draws it after the plugins: what the engine
// drew of its own (the text that reached it), with what a plugin drew around
// it. `text` is the status command's output.
export async function statusLine($: Engine, w: World, text: string | null): Promise<string> {
  w.statusBeneath = undefined
  const tree = await $.ui.render({
    component: 'StatusLine',
    surface: 'terminal',
    requestId: 'status-line',
    props: { text, isManaged: false, isWorking: false, maxRows: 5, columns: 120 },
  } as Parameters<Engine['ui']['render']>[0])
  return shown(tree, w.statusBeneath ?? null)
}

function shown(node: unknown, beneath: string | null): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(one => shown(one, beneath)).join('')
  if (typeof node !== 'object' || node === null) return ''
  const element = node as { type?: unknown; children?: unknown; props?: { children?: unknown } }
  if (element.type === 'engine') return beneath ?? ''
  return shown(element.children ?? element.props?.children ?? [], beneath)
}

// the session's log, one parsed record a line, as last written.
export function logLines(w: World): LogRecord[] {
  const text = w.files.get(LOG) ?? ''
  return text
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as LogRecord)
}

// the core's state, as the plugin last set it in $.state.
export function coreState(w: World): unknown {
  return w.state.get(stateAt({ plugin: PLUGIN, key: 'core' }))?.value
}

// a value of the plugin's in $.state, by key, as last set, and the version it
// stands at.
export function stateOf(w: World, key: string): { value: unknown; version: number } | undefined {
  return w.state.get(stateAt({ plugin: PLUGIN, key }))
}

// a new copy's start after a reload, as the old copy sees it: the core's state
// written again at once, on the version read (changed by `change`, for a new
// copy that does not resume it). returns what stands from then on. the kit never
// runs two copies of the plugin in one test, so the old copy's test plays the
// new one by this write.
export function claimByNewCopy(w: World, change: (value: CoreState) => CoreState = value => value): { value: unknown; version: number } {
  const standing = stateOf(w, 'core')
  if (standing === undefined) throw new Error('no state was written')
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const claimed = { value: change(copy(standing.value as CoreState)), version: standing.version + 1 }
  w.state.set(stateAt({ plugin: PLUGIN, key: 'core' }), claimed)
  return copy(claimed)
}

// the log of a session id, one parsed record a line, as last written.
export function logOf(w: World, sessionId: string): LogRecord[] {
  const text = w.files.get(`${DATA}/logs/${sessionId}.jsonl`) ?? ''
  return text
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as LogRecord)
}

// the session starts once more in the copy that runs, as the engine raises it.
export function startAgain($: Engine, isInteractive = false) {
  return $.session.start({ cwd: '/projects/demo', surface: 'terminal', isInteractive })
}

// the session ends as the engine raises it: for `clear` (a /clear) and `resume`
// the process goes on under the new id `next`, which $.session.id() answers from
// then on, and no session.start follows. `other`: it ends for good.
export async function endSession($: Engine, w: World, reason: 'clear' | 'resume' | 'other', next: string) {
  const ending = w.sessionId
  const result = await $.session.end({ reason, sessionId: ending, resume: { id: ending } } as Parameters<Engine['session']['end']>[0])
  w.sessionId = next
  return result
}

// shared by the tests/engine-*.test.ts files: the engine beneath the plugin,
// as hooks of the test's own, and the calls a test raises as the engine does.
// docs/design.md is the specification these tests pin.
import { mock, test } from 'claude-code/testing'
import type { Engine, MockClock, TestOptions } from 'claude-code/testing'
import type { AgentInfo, AgentReportResult, AgentStatus, On, TurnStepResult, TurnStepToolUse, TurnUsage } from 'claude-code'
import type { Calibration, LogRecord } from '../types'
import type { Random } from './core-fixtures'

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

// a first step that read 99% of a 100,000-token prefix: reused.
export const REUSED: TurnUsage = {
  input_tokens: 500,
  output_tokens: 10,
  cache_read_input_tokens: 99_000,
  cache_creation_input_tokens: 500,
  model: OPUS,
}
// a first step that read half of it and wrote 1%: partly, with a small write.
export const HALF: TurnUsage = {
  input_tokens: 49_000,
  output_tokens: 10,
  cache_read_input_tokens: 50_000,
  cache_creation_input_tokens: 1_000,
  model: OPUS,
}

// what the fork's model asks for in every response: a tool. a ping's step
// that reaches the engine beneath shows it.
export const BASH_USE: TurnStepToolUse = { name: 'Bash', input: { command: 'ls' } }

// the engine's type for an agent can gain required members from one version
// to the next. each fixture is checked against the members it holds, then
// taken as the engine's whole type, so a new member does not break it.
type AgentFixture = Pick<
  AgentInfo,
  | 'id' | 'description' | 'type' | 'status' | 'parentId' | 'spawnedBy' | 'teammateId' | 'name' | 'kind' | 'taskStatus' | 'label'
  | 'startTime' | 'cwd' | 'model' | 'tokenCount' | 'tokenSamples' | 'lastRequest' | 'hasRow'
>

export type Row = {
  status?: AgentStatus
  // the last request's start; none: the agent made no request yet.
  at?: number | null
  ttl?: '5m' | '1h' | null
  // the last request's effort; null: none (the agent takes the session's).
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
  parentId?: string
  spawnedBy?: string
  type?: string
  // the kind of task: local_agent (a subagent) when not given, or
  // in_process_teammate (a teammate).
  kind?: AgentInfo['kind']
  // a teammate's address in its team, and the name SendMessage addresses an
  // agent by; left out when not given.
  teammateId?: string
  name?: string
  // the task's own status, as the engine stores it; when not given, the
  // status for an ended agent, else running.
  taskStatus?: AgentInfo['taskStatus']
}

// one row of $.agent.list(): a helper, by default waiting on the five-minute
// cache, its last request at T0, at effort high.
export function row(
  id: string,
  { status = 'waiting', at = T0, ttl = '5m', effort = 'high', parentId, spawnedBy, type = 'general-purpose', kind = 'local_agent', teammateId, name, taskStatus }: Row = {},
): AgentInfo {
  const isEnded = status === 'completed' || status === 'failed' || status === 'killed'
  return {
    id,
    description: `work of ${id}`,
    type,
    status,
    ...(parentId === undefined ? {} : { parentId }),
    ...(spawnedBy === undefined ? {} : { spawnedBy }),
    ...(teammateId === undefined ? {} : { teammateId }),
    ...(name === undefined ? {} : { name }),
    kind,
    taskStatus: taskStatus ?? (isEnded ? status : 'running'),
    label: `work of ${id}`,
    startTime: T0 - 600_000,
    cwd: '/projects/demo',
    model: OPUS,
    tokenCount: 100_000,
    tokenSamples: [],
    ...(at === null ? {} : { lastRequest: { at, model: OPUS, ...(effort === null ? {} : { effort }), ...(ttl === null ? {} : { cacheTtl: ttl }) } }),
    hasRow: true,
  } satisfies AgentFixture as AgentInfo
}

// each spawn the plugin asked of the engine, as the engine beneath saw it,
// and the agent id it answered (none for a refused one).
export type Spawn = {
  at: number
  prompt: unknown
  subagentType: unknown
  parentAgentId: unknown
  agentId?: string
}

export type Step = { agentId?: string; index: number; effort: unknown; at: number }
export type ToolSeen = { tool: string; agentId?: string; input: Record<string, unknown> }

export type World = {
  clock: MockClock
  // the session's agents, as $.agent.list() answers them; a test may change
  // them. each ping the engine started is added, as the engine lists it.
  agents: AgentInfo[]
  spawns: Spawn[]
  // how the engine answers the plugin's spawns: start the fork, or refuse it.
  spawnAnswer: 'start' | 'deny'
  // the model's usage for each agent's first step; REUSED when not given.
  usage: Map<string, TurnUsage | null>
  // the model requests that reached the engine, in order.
  steps: Step[]
  // the tool calls that reached the engine, in order.
  tools: ToolSeen[]
  // the reports that reached the engine (the parent's notice), in order.
  reports: { agentId: string; text: string }[]
  // the files, by absolute path, and each write, in order.
  files: Map<string, string>
  writes: { path: string; text: string }[]
  // every write the plugin makes fails.
  isWriteBroken: boolean
  toasts: string[]
  // the plugin's store, kept between sessions, and each value set in it.
  store: Map<string, unknown>
  storeSets: { key: string; value: unknown }[]
  // the session's state ($.state), by plugin, key and id, and each value set.
  state: Map<string, { value: unknown; version: number }>
  stateSets: { plugin: string; key: string; value: unknown }[]
  // the status line's text as it reached the engine's own drawing, last.
  statusBeneath: string | null | undefined
  // tool calls of the test's that the engine holds until the test opens
  // them: one in progress, by agent id.
  gates: Map<string, Promise<void>>
  minted: number
  // the session id $.session.id() answers; a test may change it, as a /clear
  // does.
  sessionId: string
  // $.session.id() fails while this is set.
  isSessionIdBroken: boolean
  // the plugin's writes of $.state that the engine refused (a version that
  // another write beat), in order.
  stateRefusals: { plugin: string; key: string }[]
  // called each time the plugin reads the agent list, before the list is
  // answered: a test can raise something at that moment.
  onList?: () => void
  // awaited before a state read, so tests can model a concurrent handover.
  onStateGet?: (e: { plugin: string; key: string }) => Promise<void>
  // called at each write of $.state, before the engine checks its version: a
  // test can write the state at that moment, as another copy of the plugin.
  onStateSet?: (e: { plugin: string; key: string }) => void
  // Fault injection at the engine boundaries of detached work.
  onSpawnAnswered?: () => void
  onClockNow?: () => void
  onStop?: () => void
  onCleanup?: () => void
  // while set, each write of $.state takes this long, on the mocked clock.
  stateSetMs?: number
}

export type Options = {
  agents?: AgentInfo[]
  // what the plugin's store holds at the start, by key.
  store?: Record<string, unknown>
  // the calibration the store holds from an earlier session, under whatever
  // key the plugin reads it by (docs/design.md does not name the key).
  storedCalibration?: Calibration
  depth?: number
  // every write the plugin makes fails, from the session's start.
  isWriteBroken?: boolean
  // what a reload keeps: see acrossReload.
  kept?: Kept
  // how long the engine takes to answer a spawn, after it lists the fork; none:
  // it answers at once.
  spawnAnswerMs?: number
  // when a started fork's row says it started: 'fixture', the row's own (ten
  // minutes before T0, before any launch: never mapped from the list); 'spawn',
  // the time of the spawn, as the engine lists it; 'none', no startTime at all.
  pingStart?: 'fixture' | 'spawn' | 'none'
  // the session id at the start; SESSION when not given.
  sessionId?: string
  // Installed before session start, when log cleanup is launched.
  onCleanup?: () => void
  // how long the engine's model request takes, from a step's start to its
  // result; none: it answers at once.
  stepMs?: number
}

// what a hot reload of the plugin keeps, and the test engine's own state does
// not: the session's state, the files, the plugin's store, the agents, the
// time the reload came at (null until it came) and the ping ids minted.
export type Kept = {
  state: Map<string, { value: unknown; version: number }>
  files: Map<string, string>
  store: Map<string, unknown>
  agents: AgentInfo[]
  now: number | null
  minted: number
}

// a hot reload of the plugin in the middle of a session, as two tests of one
// file. the kit loads the module afresh for each test and offers no reload
// within one, so the first test runs the session up to the reload, and its end
// drops the module with its timers, as a reload does. the second, named
// `name`, loads the module again on what the first left (the session's state,
// which survives a reload). the kit runs a file's tests in order.
export function acrossReload(
  name: string,
  options: TestOptions,
  before: ($: Engine, on: On, kept: Kept) => Promise<World>,
  after: ($: Engine, on: On, kept: Kept) => Promise<unknown>,
) {
  acrossReloadWithOptions(name, options, options, before, after)
}

// the same, with the plugin's options changed at the reload, as a change in
// /config reloads the hooks module with the new options: `optionsBefore` up to
// the reload, `optionsAfter` from it.
export function acrossReloadWithOptions(
  name: string,
  optionsBefore: TestOptions,
  optionsAfter: TestOptions,
  before: ($: Engine, on: On, kept: Kept) => Promise<World>,
  after: ($: Engine, on: On, kept: Kept) => Promise<unknown>,
) {
  let handed: Kept | null = null
  test(`${name} (until the reload)`, optionsBefore, async ($, on) => {
    const kept: Kept = { state: new Map(), files: new Map(), store: new Map(), agents: [], now: null, minted: 0 }
    const w = await before($, on, kept)
    kept.now = w.clock.now()
    kept.agents = w.agents
    kept.minted = w.minted
    handed = kept
  })
  test(name, optionsAfter, async ($, on) => {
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
    // Keep the kit's timers; replace only its clock read with the same value
    // plus an optional failure. The kit permits one handler per event.
    clock: mock.clock(((...args: unknown[]) => {
      if (args[0] !== 'clock.now') Reflect.apply(on, undefined, args)
    }) as On, { now: isReload ? (kept.now ?? T0) : T0 }),
    agents: isReload ? kept.agents : (options.agents ?? []),
    spawns: [],
    spawnAnswer: 'start',
    usage: new Map(),
    steps: [],
    tools: [],
    reports: [],
    files: kept?.files ?? new Map(),
    writes: [],
    isWriteBroken: options.isWriteBroken ?? false,
    toasts: [],
    store: kept?.store ?? new Map(Object.entries(options.store ?? {})),
    storeSets: [],
    state: kept?.state ?? new Map(),
    stateSets: [],
    statusBeneath: undefined,
    gates: new Map(),
    minted: isReload ? kept.minted : 0,
    sessionId: options.sessionId ?? SESSION,
    isSessionIdBroken: false,
    stateRefusals: [],
    onCleanup: options.onCleanup,
  }
  if (kept !== undefined && !isReload) for (const [key, value] of Object.entries(options.store ?? {})) kept.store.set(key, value)
  on('clock.now', () => {
    w.onClockNow?.()
    return { value: w.clock.now() }
  })
  mock.env(on, {})
  on('session.id', () => {
    if (w.isSessionIdBroken) throw new Error('the session id is not available in the test')
    return { value: w.sessionId }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_CODE_SESSION_ID: w.sessionId } }))
  on('agent.list', () => {
    w.onList?.()
    return { value: w.agents.map(one => ({ ...one })) }
  })
  on('agent.limits', () => ({ value: { concurrent: 20, depth: options.depth ?? DEPTH, isBackgroundEnabled: true } }))
  // the engine starts the fork, lists it, and answers its id; or refuses it.
  // the kit hands a plugin's $.agent.spawn to this hook in the Agent tool's
  // own shape (subagent_type) and reads the started agent's id from the
  // Agent tool's record (result.agentId), not from the declared agentId:
  // found by probes on Claude Code 2.1.332 and 2.1.341. both are answered.
  on('agent.spawn', async (_$, e) => {
    const input = e as unknown as Record<string, unknown>
    const spawn: Spawn = {
      at: w.clock.now(),
      prompt: input.prompt,
      subagentType: input.subagentType ?? input.subagent_type,
      parentAgentId: input.parentAgentId,
    }
    w.spawns.push(spawn)
    if (w.spawnAnswer === 'deny') return { deny: 'refused in the test' }
    const agentId = `ping-${++w.minted}`
    spawn.agentId = agentId
    const parent = typeof spawn.parentAgentId === 'string' ? spawn.parentAgentId : undefined
    const started = row(agentId, { status: 'running', at: null, parentId: parent, spawnedBy: PLUGIN, type: 'fork' })
    if (options.pingStart === 'spawn') started.startTime = spawn.at
    if (options.pingStart === 'none') delete (started as Partial<AgentInfo>).startTime
    w.agents.push(started)
    if (options.spawnAnswerMs !== undefined) await w.clock.sleep(options.spawnAnswerMs)
    w.onSpawnAnswered?.()
    return { model: OPUS, agentId, result: { agentId } } as never
  })
  // the model's answer to a request: a tool call, with the usage the test set
  // for the agent's first step. a fork that made its request is listed with it.
  on('turn.step', async function* (_$, e) {
    w.steps.push({ agentId: e.agentId, index: e.index, effort: e.effort, at: w.clock.now() })
    const agent = w.agents.find(one => one.id === e.agentId)
    if (agent !== undefined && agent.spawnedBy === PLUGIN) {
      agent.lastRequest = { at: w.clock.now(), model: OPUS, cacheTtl: '5m' }
    }
    if (options.stepMs !== undefined) await w.clock.sleep(options.stepMs)
    const usage = e.agentId !== undefined && w.usage.has(e.agentId) ? (w.usage.get(e.agentId) ?? null) : REUSED
    const result: TurnStepResult = { turnId: e.turnId, index: e.index, answer: '', toolUses: [BASH_USE], stopReason: 'tool_use', usage }
    return result
  })
  // the engine running a tool: held while the test keeps its gate shut.
  on('tool.call', async (_$, e) => {
    const input = e as unknown as Record<string, unknown>
    const agentId = typeof input.agentId === 'string' ? input.agentId : undefined
    w.tools.push({ tool: e.tool, agentId, input })
    const gate = agentId === undefined ? undefined : w.gates.get(agentId)
    if (gate !== undefined) await gate
    if (e.tool === 'TaskStop') w.onStop?.()
    if (e.tool === 'TaskStop') return { result: { message: 'stopped', task_id: String(input.task_id), task_type: 'local_agent' } } as never
    return { result: 'ok' } as never
  })
  on('agent.report', (_$, e) => {
    w.reports.push({ agentId: e.agentId, text: e.text })
    return { text: e.text }
  })
  on('ui.toast', (_$, e) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.render', { component: 'StatusLine' }, (_$, e, next) => {
    w.statusBeneath = e.props.text
    return next(e)
  })
  on('fs.write', (_$, e) => {
    if (w.isWriteBroken) return { deny: 'EACCES: permission denied in the test' }
    w.files.set(e.path, e.text)
    w.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('fs.read', (_$, e) => {
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${e.path}'`)
    return { value: text }
  })
  on('fs.exists', (_$, e) => ({ value: isThere(w, e.path) }))
  on('fs.stat', (_$, e) => {
    if (!isThere(w, e.path)) throw new Error(`ENOENT: no such file or directory, stat '${e.path}'`)
    const kind = w.files.has(e.path) ? ('file' as const) : ('dir' as const)
    return { value: { kind, size: (w.files.get(e.path) ?? '').length, mtimeMs: T0, isLink: false } } as never
  })
  on('fs.list', (_$, e) => {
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
  on('store.get', (_$, e) => ({ value: w.store.has(e.key) ? w.store.get(e.key) : options.storedCalibration }))
  on('store.set', (_$, e) => {
    const value = JSON.parse(JSON.stringify(e.value)) as unknown
    w.store.set(e.key, value)
    w.storeSets.push({ key: e.key, value })
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    w.store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...w.store.keys()] }))
  // the session's state, held here in place of the kit's own, which a test's
  // end drops; a get returns a copy of what was set.
  on('state.get', async (_$, e) => {
    await w.onStateGet?.(e)
    return { value: w.state.get(stateAt(e)) ?? { value: undefined, version: 0 } } as never
  })
  on('state.set', async (_$, e) => {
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
  await $.session.start({ cwd: '/projects/demo', surface: 'terminal', isInteractive: true })
  return w
}

function isThere(w: World, path: string): boolean {
  return w.files.has(path) || [...w.files.keys()].some(one => one.startsWith(`${path}/`))
}

// moves the clock to `ms` after T0, every tick on the way run in order.
export function at(w: World, ms: number): Promise<void> {
  return w.clock.set(T0 + ms)
}

// the spawns for a helper, and the id of its nth ping (1 for the first).
export function spawnsOf(w: World, helperId: string): Spawn[] {
  return w.spawns.filter(one => one.parentAgentId === helperId)
}
export function pingOf(w: World, helperId: string, nth = 1): string {
  const id = spawnsOf(w, helperId)[nth - 1]?.agentId
  if (id === undefined) throw new Error(`no ping ${nth} of ${helperId} was started`)
  return id
}

// a model request of an agent's turn, as the engine raises it before it sends
// one: the stream drained as the engine does, its result returned.
export async function step($: Engine, agentId: string, index: number, effort: 'low' | 'medium' | 'high' = 'medium'): Promise<TurnStepResult> {
  const stream = $.turn.step({ turnId: `turn-${agentId}`, index, model: OPUS, effort, messageCount: index + 1, agentId })
  let item = await stream.next()
  while (!item.done) item = await stream.next()
  return item.value
}

// a tool call in an agent's loop, as its model makes it.
export function toolCall($: Engine, agentId: string, input: Record<string, unknown> = { tool: 'Bash', command: 'ls' }) {
  return $.tool.call({ ...input, agentId } as Parameters<Engine['tool']['call']>[0])
}

// an agent ends and the engine raises its report; it is listed as ended.
export function report($: Engine, w: World, agentId: string, status: 'completed' | 'failed' | 'stopped' = 'completed'): Promise<AgentReportResult> {
  const agent = w.agents.find(one => one.id === agentId)
  if (agent !== undefined) {
    agent.status = status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'killed'
    agent.taskStatus = agent.status === 'completed' ? 'completed' : agent.status === 'failed' ? 'failed' : 'killed'
  }
  const parent = agent?.parentId
  return $.agent.report({
    agentId,
    ...(parent === undefined ? {} : { parentAgentId: parent }),
    subagentType: agent?.type ?? 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    status,
    text: 'ok',
  })
}

// a ping's whole life after its launch, as the engine runs it: its first
// request `delay` after now, a second one the plugin is to end, its report.
export async function runPing($: Engine, w: World, pingId: string, delay = 2 * SECOND) {
  await w.clock.advance(delay)
  await step($, pingId, 0)
  await step($, pingId, 1)
  await report($, w, pingId)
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

// the log of a session id, one parsed record a line, as last written.
export function logOf(w: World, sessionId: string): LogRecord[] {
  const text = w.files.get(`${DATA}/logs/${sessionId}.jsonl`) ?? ''
  return text
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as LogRecord)
}

// the agent types that the plugin's option agentTypes names, by the rule of
// docs/design.md, "Agent types": the text split at commas, each name trimmed,
// empty names and repeats dropped; a value that is not a string names none.
export function optionNames(value: unknown): string[] {
  if (typeof value !== 'string') return []
  const names: string[] = []
  for (const piece of value.split(',')) {
    const name = piece.trim()
    if (name !== '' && !names.includes(name)) names.push(name)
  }
  return names
}

// names a user could write in the option: agent types, one that differs from
// another by case only, names of an object's own properties, names outside
// ASCII, a name with a space inside.
export const OPTION_NAMES = [
  'Explore',
  'explore',
  'Plan',
  'code-reviewer',
  'my agent',
  'general-purpose',
  'Ébauche',
  'エージェント',
  '__proto__',
  'toString',
  'constructor',
] as const

// an option text: names, empty names and repeats, with spaces around and
// inside the list.
export function optionText(r: Random): string {
  const pad = () => r.pick(['', '', '', ' ', '  '])
  const items: string[] = []
  const n = 1 + r.int(5)
  for (let i = 0; i < n; i++) {
    const roll = r.next()
    const name = roll < 0.15 ? '' : roll < 0.3 && items.length > 0 ? r.pick(items).trim() : r.pick(OPTION_NAMES)
    items.push(`${pad()}${name}${pad()}`)
  }
  return items.join(',')
}

// the white space a user can type or paste around a name, each that trimming
// removes: the tab, the line tabulation, the form feed, the space, the
// no-break space, the other spaces of Unicode's class Zs (the ogham space
// mark, the en quad to the hair space, the narrow no-break space, the medium
// mathematical space, the ideographic space), the zero width no-break space,
// and the line breaks: line feed, carriage return, line and paragraph
// separators.
export const WHITE_SPACE = [
  '\t', '\v', '\f', ' ', '\u00a0', '\u1680',
  '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a',
  '\u202f', '\u205f', '\u3000', '\ufeff',
  '\n', '\r', '\u2028', '\u2029',
] as const

// characters that are no comma: the design splits the text at commas only,
// so each of these stays inside a name. a line break, a tab, a semicolon,
// a bar, a slash, and the ideographic and full-width commas of CJK text.
export const NOT_COMMAS = ['\n', '\r\n', '\t', ';', '|', '/', '\u3001', '\uff0c'] as const

// an option text as a user could type or write it in the settings file:
// names, empty names and repeats, with any white space around a name, and
// white space or a character that is no comma inside one.
export function widerOptionText(r: Random): string {
  const pad = (): string => {
    const n = r.pick([0, 0, 1, 1, 2])
    let out = ''
    for (let i = 0; i < n; i++) out += r.pick(WHITE_SPACE)
    return out
  }
  const word = (): string => {
    if (!r.chance(0.25)) return r.pick(OPTION_NAMES)
    // two names joined by white space or a character that is no comma
    return `${r.pick(OPTION_NAMES)}${r.chance(0.5) ? r.pick(WHITE_SPACE) : r.pick(NOT_COMMAS)}${r.pick(OPTION_NAMES)}`
  }
  const items: string[] = []
  const n = 1 + r.int(5)
  for (let i = 0; i < n; i++) {
    const roll = r.next()
    const name = roll < 0.15 ? '' : roll < 0.3 && items.length > 0 ? r.pick(items).trim() : word()
    items.push(`${pad()}${name}${pad()}`)
  }
  return items.join(',')
}

// the session ends as the engine raises it: for `clear` (a /clear) and `resume`
// the process goes on under the new id `next`, which $.session.id() answers from
// then on, and no session.start follows.
export async function endSession($: Engine, w: World, reason: 'clear' | 'resume', next: string): Promise<void> {
  const ending = w.sessionId
  await $.session.end({ reason, sessionId: ending, resume: { id: ending } } as Parameters<Engine['session']['end']>[0])
  w.sessionId = next
}

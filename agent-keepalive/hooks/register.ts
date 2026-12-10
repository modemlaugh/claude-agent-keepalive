// agent-keepalive: keeps a waiting helper agent's five-minute prompt cache
// warm. docs/design.md is the specification. the core (./core) decides; this
// module makes every engine call: it reads the agent list on a timer, asks the
// core what to do, spawns and stops the pings, bounds each ping to one model
// request with no tools, consumes its report, writes the log, and keeps the
// core's state in $.state so that a reload resumes it.
//
// the engine's source scan refuses a module that passes `$` to a function
// made inside `register`: every function that takes `$` is declared at the
// top of this module.
import type { AgentInfo, EngineInterface, Hook, MatchedHook, Register, Timer, TurnStepInput, TurnStepResult } from 'claude-code'
import {
  DEFAULT_CONFIG,
  PING_PROMPT,
  initialState,
  launchFailed,
  launched,
  pingEnded,
  stepFinished,
  stepStarted,
  tick,
  warmCount,
} from './core'
import type { AgentView, Calibration, CoreState, Launch, LogRecord, PendingTool, Usage } from './core'

// -- names and limits --

const CONFIG = DEFAULT_CONFIG
// the core's whole state, in the session's state.
const CORE = { plugin: 'agent-keepalive', key: 'core' } as const
// the calibration, in the plugin's store, across sessions.
const CALIBRATION_KEY = 'calibration'
// a log file keeps its last lines, this many.
const LOG_LINES = 5000
// log files older than this are removed at a session's start, where the
// engine offers $.fs.remove.
const LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
// what a ping's tool call is told, the reason a ping's report is consumed
// with, and the toast of a failed log write: fixed text, nobody's message.
const NO_TOOLS = 'agent-keepalive: a keepalive ping uses no tools'
const CONSUMED = 'agent-keepalive: keepalive ping'
const WRITE_FAILED = 'agent-keepalive could not write its log; it keeps working'

// -- the module's state. a reload starts it over; $.state and $.store stay --

// the core's state; null until the session starts.
let core: CoreState | null = null
// this plugin's name, as an agent row's spawnedBy and next.origin carry it.
let pluginName = 'agent-keepalive'
let tickTimer: Timer | null = null
let isTicking = false
// the agent rows of the latest tick, for the status line.
let lastAgents: AgentView[] = []
// every agent known to be one of this plugin's pings: a spawn's answer, a
// row whose spawnedBy names the plugin, an event that was judged a ping's.
const knownPings = new Set<string>()
// the helper's effort for each launch, by the core's key, then by the ping's
// id once its spawn answered. not kept across a reload.
const effortByKey = new Map<string, TurnStepInput['effort']>()
const effortByPing = new Map<string, TurnStepInput['effort']>()
// spawns asked of the engine and not answered yet.
let spawning = 0
// the core's events of pings whose spawn has not answered yet, by agent id,
// in the order they came: delivered once `launched` maps the id.
const held = new Map<string, PingEvent[]>()
// each agent's tool calls in progress, oldest first: names and numbers only.
const toolsInProgress = new Map<string, PendingTool[]>()
// where the log goes; null when the engine gives no plugin data folder.
let logPath: string | null = null
// the writes of the log, and of the state, one at a time.
let logQueue: Promise<void> = Promise.resolve()
let stateQueue: Promise<void> = Promise.resolve()
// what $.state and $.store last took, as JSON: an unchanged value is not set again.
let savedState: string | null = null
let savedCalibration: string | null = null
let isWriteToastShown = false

type PingEvent =
  | { kind: 'step'; index: number; at: number }
  | { kind: 'result'; at: number; usage: Usage | null; serverToolUses: number }
  | { kind: 'end'; status: 'completed' | 'failed' | 'stopped'; at: number }

type Delivered = { answer: 'pass' | 'end'; logs: LogRecord[] }

// -- the session's start --

const sessionStarted: Hook<'session.start'> = async ($, e, next) => {
  try {
    await startSession($)
  } catch {
    // the plugin sits this session out rather than hold up its start.
  }
  return next(e)
}

async function startSession($: EngineInterface) {
  tickTimer?.cancel()
  tickTimer = null
  pluginName = $.plugin.name
  const session = await $.session.id()
  const env = await $.process.hookEnv()
  const data = env.CLAUDE_PLUGIN_DATA
  const folder = data === undefined || data === '' ? null : `${data}/logs`
  logPath = folder === null ? null : `${folder}/${session}.jsonl`
  const stored = await $.store.get(CALIBRATION_KEY).catch(() => undefined)
  const calibration = isCalibration(stored) ? stored : undefined
  savedCalibration = calibration === undefined ? null : JSON.stringify(calibration)
  const { value } = await $.state.get(CORE)
  // a state from another session is not resumed: the session starts afresh,
  // with the stored calibration.
  if (isResumable(value, session)) {
    core = value
    savedState = JSON.stringify(value)
  } else {
    core = initialState(session, calibration, CONFIG)
    savedState = null
  }
  for (const ping of Object.values(core.pings)) if (ping.pingId !== undefined) knownPings.add(ping.pingId)
  tickTimer = $.clock.every(CONFIG.tickMs, () => void onTick($))
  await save($)
  if (folder !== null) void removeOldLogs($, folder)
}

function isCalibration(value: unknown): value is Calibration {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  const isNumbers = (xs: unknown) => Array.isArray(xs) && xs.every(x => Number.isFinite(x))
  return Number.isFinite(v.pingAfterMs) && isNumbers(v.delays) && isNumbers(v.lateness)
}

function isResumable(value: unknown, session: string): value is CoreState {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    v.v === 1 &&
    v.session === session &&
    typeof v.helpers === 'object' &&
    v.helpers !== null &&
    typeof v.pings === 'object' &&
    v.pings !== null &&
    isCalibration(v.calibration)
  )
}

// the log files older than 30 days, where the engine offers $.fs.remove.
// Claude Code 2.1.332 has none: there the first call throws, and the cleanup
// ends.
type RemovingFs = { remove: (path: string) => Promise<void> }

async function removeOldLogs($: EngineInterface, folder: string) {
  try {
    const now = await $.clock.now()
    const entries = await $.fs.list(folder)
    for (const entry of entries) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.jsonl') || !(entry.mtimeMs < now - LOG_MAX_AGE_MS)) continue
      await ($.fs as unknown as RemovingFs).remove(`${folder}/${entry.name}`)
    }
  } catch {
    // no folder yet, or no $.fs.remove in this version: nothing is removed.
  }
}

// -- each tick --

async function onTick($: EngineInterface) {
  if (core === null || isTicking) return
  isTicking = true
  try {
    await runTick($)
  } catch {
    // an engine call failed: the next tick reads the list again.
  } finally {
    isTicking = false
  }
}

async function runTick($: EngineInterface) {
  const now = await $.clock.now()
  const list = await $.agent.list()
  const limits = await $.agent.limits()
  if (core === null) return
  for (const info of list) if (info.spawnedBy === pluginName) knownPings.add(info.id)
  const agents = list.map(viewOf)
  lastAgents = agents
  const out = tick(core, { now, agents, depthLimit: limits.depth, config: CONFIG })
  core = out.state
  for (const launch of out.launches) {
    if (launch.effort !== undefined) effortByKey.set(launch.key, launch.effort as TurnStepInput['effort'])
  }
  // counted before any await, so that a ping's events that come before its
  // spawn answers are held for it.
  spawning += out.launches.length
  // the state first: a reload from here on keeps the pings in flight.
  await commit($, out.logs)
  // neither waits on the other, and neither holds up the next tick.
  for (const id of out.stops) void stopPing($, id)
  for (const launch of out.launches) void launchPing($, launch)
}

function viewOf(info: AgentInfo): AgentView {
  const view: AgentView = {
    id: info.id,
    status: info.status,
    kind: info.kind,
    own: info.spawnedBy === pluginName || knownPings.has(info.id),
  }
  if (info.parentId !== undefined) view.parentId = info.parentId
  if (info.model !== undefined) view.model = info.model
  const request = info.lastRequest
  if (request !== undefined) {
    view.lastRequest = { at: request.at, model: request.model }
    if (request.effort !== undefined) view.lastRequest.effort = request.effort
    if (request.cacheTtl !== undefined) view.lastRequest.cacheTtl = request.cacheTtl
  }
  const tool = toolsInProgress.get(info.id)?.at(-1)
  if (tool !== undefined) view.pendingTool = { ...tool }
  return view
}

async function launchPing($: EngineInterface, launch: Launch) {
  // the session the launch is of: a later session.start may have begun another.
  const session = core?.session
  let answer: unknown
  try {
    answer = await $.agent.spawn({
      prompt: PING_PROMPT,
      subagentType: 'fork',
      parentAgentId: launch.helperId,
      description: `keepalive ping of ${launch.helperId}`,
    })
  } catch {
    answer = undefined
  }
  const at = await $.clock.now()
  // from here to the commit nothing awaits: no event of the ping comes between.
  spawning = Math.max(0, spawning - 1)
  const effort = effortByKey.get(launch.key)
  effortByKey.delete(launch.key)
  const result = answer as { deny?: unknown; agentId?: unknown } | undefined
  const pingId = typeof result?.deny !== 'string' && typeof result?.agentId === 'string' && result.agentId !== '' ? result.agentId : null
  // a ping of this plugin's in any case: its events are bounded and its report consumed.
  if (pingId !== null) knownPings.add(pingId)
  const logs: LogRecord[] = []
  if (core !== null && core.session === session) {
    if (typeof result?.deny === 'string') {
      const r = launchFailed(core, { key: launch.key, reason: 'launch-denied', at, config: CONFIG })
      core = r.state
      logs.push(...r.logs)
    } else if (pingId !== null) {
      if (effort !== undefined) effortByPing.set(pingId, effort)
      const r = launched(core, { key: launch.key, pingId, at, config: CONFIG })
      core = r.state
      logs.push(...r.logs)
      // the events that came before the spawn answered, in the order they came.
      for (const event of held.get(pingId) ?? []) logs.push(...deliver(pingId, event).logs)
      held.delete(pingId)
    } else {
      // a spawn result with neither an agent id nor a refusal.
      const r = launchFailed(core, { key: launch.key, reason: 'launch-error', at, config: CONFIG })
      core = r.state
      logs.push(...r.logs)
    }
  }
  // every spawn answered: events held for an id no spawn gave belong to no ping in flight.
  if (spawning === 0) held.clear()
  await commit($, logs)
}

async function stopPing($: EngineInterface, id: string) {
  try {
    await $.tool.call({ tool: 'TaskStop', task_id: id })
  } catch {
    // the engine did not stop it: the core freed its slot all the same.
  }
}

// -- a ping's events --

// an event is one of this plugin's pings' when its agent is a known ping, or
// when the engine raised it for an agent this plugin spawned (next.origin).
// decided from the first event, before the spawn answers.
function isOwnPing(agentId: string | undefined, origin: { readonly plugin: string }): agentId is string {
  if (agentId === undefined) return false
  const isOwn = knownPings.has(agentId) || origin.plugin === pluginName || isMapped(agentId)
  if (isOwn) knownPings.add(agentId)
  return isOwn
}

const isMapped = (agentId: string): boolean => core !== null && Object.values(core.pings).some(p => p.pingId === agentId)

const byIndex = (event: PingEvent): 'pass' | 'end' => (event.kind === 'step' && event.index > 0 ? 'end' : 'pass')

// hands a ping's event to the core now, or holds it until the ping's spawn
// answers. a step's answer is by its index alone while it is held.
function toCore(agentId: string, event: PingEvent): Delivered {
  if (core === null || isMapped(agentId) || spawning === 0) return deliver(agentId, event)
  const list = held.get(agentId) ?? []
  list.push(event)
  held.set(agentId, list)
  return { answer: byIndex(event), logs: [] }
}

function deliver(agentId: string, event: PingEvent): Delivered {
  if (core === null) return { answer: byIndex(event), logs: [] }
  if (event.kind === 'step') {
    const r = stepStarted(core, { pingId: agentId, index: event.index, at: event.at })
    core = r.state
    return { answer: r.answer, logs: [] }
  }
  if (event.kind === 'result') {
    const r = stepFinished(core, {
      pingId: agentId,
      index: 0,
      at: event.at,
      usage: event.usage,
      serverToolUses: event.serverToolUses,
      config: CONFIG,
    })
    core = r.state
    return { answer: 'pass', logs: r.logs }
  }
  const r = pingEnded(core, { pingId: agentId, status: event.status, at: event.at, config: CONFIG })
  core = r.state
  return { answer: 'pass', logs: r.logs }
}

// one step: the first request goes on to the engine, at the helper's effort
// when it is known; every later one is answered here, with no request. the
// bound holds by the step's index even when the bookkeeping fails.
const stepped: Hook<'turn.step'> = async function* ($, e, next) {
  const agentId = e.agentId
  if (!isOwnPing(agentId, next.origin)) return yield* next(e)
  let answer: 'pass' | 'end' = e.index > 0 ? 'end' : 'pass'
  try {
    const at = await $.clock.now()
    answer = toCore(agentId, { kind: 'step', index: e.index, at }).answer
  } catch {
    // the clock did not answer: the core learns nothing of this step.
  }
  if (answer === 'end') {
    const ended: TurnStepResult = { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
    return ended
  }
  void save($)
  const effort = effortByPing.get(agentId)
  const result = yield* next(effort === undefined ? e : { ...e, effort })
  try {
    const at = await $.clock.now()
    const { logs } = toCore(agentId, {
      kind: 'result',
      at,
      usage: (result.usage ?? null) as Usage | null,
      serverToolUses: result.serverToolUses?.length ?? 0,
    })
    await commit($, logs)
  } catch {
    // the clock did not answer: the result passes up all the same.
  }
  return result
}

// no tools for a ping. a helper's call is noted while it runs.
const toolCalled: Hook<'tool.call'> = async ($, e, next) => {
  const agentId = e.agentId
  if (agentId === undefined) return next(e)
  if (isOwnPing(agentId, next.origin)) return { deny: NO_TOOLS }
  const tool = pendingOf(e as unknown as Record<string, unknown>)
  const list = toolsInProgress.get(agentId) ?? []
  list.push(tool)
  toolsInProgress.set(agentId, list)
  try {
    return await next(e)
  } finally {
    const left = (toolsInProgress.get(agentId) ?? []).filter(one => one !== tool)
    if (left.length === 0) toolsInProgress.delete(agentId)
    else toolsInProgress.set(agentId, left)
  }
}

// a call's tool name, and for Bash its time limit and its background flag:
// never its input.
function pendingOf(input: Record<string, unknown>): PendingTool {
  const tool: PendingTool = { name: String(input.tool) }
  if (input.tool !== 'Bash') return tool
  if (typeof input.timeout === 'number' && Number.isFinite(input.timeout)) tool.timeoutMs = input.timeout
  if (typeof input.run_in_background === 'boolean') tool.background = input.run_in_background
  return tool
}

// a ping's report is consumed: the helper and its parent get no notice.
const reported: Hook<'agent.report'> = async ($, e, next) => {
  if (!isOwnPing(e.agentId, next.origin)) return next(e)
  effortByPing.delete(e.agentId)
  try {
    const at = await $.clock.now()
    const { logs } = toCore(e.agentId, { kind: 'end', status: e.status, at })
    await commit($, logs)
  } catch {
    // the clock did not answer: the report is consumed all the same.
  }
  return { consumed: CONSUMED }
}

// -- the status line --

const statusDrawn: MatchedHook<'ui.render', { component: 'StatusLine' }> = async ($, e, next) => {
  const now = await $.clock.now()
  const n = core === null ? 0 : warmCount(core, { now, agents: lastAgents, config: CONFIG })
  if (n <= 0) return next(e)
  return next({ ...e, props: { ...e.props, text: `${e.props.text ?? ''} ☀️${n}` } })
}

// -- the state and the log --

// after a change: the state to $.state, the calibration to $.store when it
// changed, and the core's records to the log.
async function commit($: EngineInterface, logs: readonly LogRecord[]) {
  await Promise.all([save($), writeLog($, logs)])
}

function save($: EngineInterface): Promise<void> {
  stateQueue = stateQueue.then(() => saveNow($)).catch(() => undefined)
  return stateQueue
}

// writes the state as it is when its turn comes, so a write queued behind
// another takes the latest.
async function saveNow($: EngineInterface) {
  const state = core
  if (state === null) return
  const text = JSON.stringify(state)
  if (text !== savedState) {
    await $.state.set(CORE, state)
    savedState = text
  }
  const calibration = JSON.stringify(state.calibration)
  if (calibration !== savedCalibration) {
    await $.store.set(CALIBRATION_KEY, state.calibration)
    savedCalibration = calibration
  }
}

function writeLog($: EngineInterface, logs: readonly LogRecord[]): Promise<void> {
  const path = logPath
  if (logs.length === 0 || path === null) return Promise.resolve()
  const lines = logs.map(one => JSON.stringify(one))
  logQueue = logQueue.then(() => appendLines($, path, lines)).catch(() => undefined)
  return logQueue
}

// read, append, keep the last lines, write. a file that cannot be read counts
// as empty; the first failed write of the session shows one toast.
async function appendLines($: EngineInterface, path: string, lines: readonly string[]) {
  let before = ''
  try {
    before = await $.fs.read(path)
  } catch {
    before = ''
  }
  const kept = [...before.split('\n').filter(line => line.trim() !== ''), ...lines].slice(-LOG_LINES)
  try {
    await $.fs.write(path, `${kept.join('\n')}\n`)
  } catch {
    if (isWriteToastShown) return
    isWriteToastShown = true
    $.ui.toast(WRITE_FAILED)
  }
}

// -- the hooks --

export const register: Register = on => {
  on('session.start', sessionStarted)
  on('turn.step', stepped)
  on('tool.call', toolCalled)
  on('agent.report', reported)
  on('ui.render', { component: 'StatusLine' }, statusDrawn)
}

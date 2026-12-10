// agent-keepalive: keeps a waiting helper agent's five-minute prompt cache
// warm. docs/design.md is the specification. the core (./core) decides; this
// module makes every engine call: it reads the agent list on a timer, asks the
// core what to do, spawns and stops the pings, bounds each ping to one model
// request with no tools, consumes its report, writes the log, and keeps the
// core's state, with the events it holds for pings the core cannot name yet,
// in $.state so that a reload resumes them.
//
// the engine's source scan refuses a module that passes `$` to a function
// made inside `register`: every function that takes `$` is declared at the
// top of this module.
import type {
  AgentInfo,
  EngineInterface,
  Hook,
  MatchedHook,
  PluginState,
  Register,
  StateSetResult,
  Timer,
  TurnStepInput,
  TurnStepResult,
} from 'claude-code'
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
import type { AgentView, Calibration, CoreState, Launch, LogRecord, PendingTool, PingState, Usage } from './core'

// -- names and limits --

const CONFIG = DEFAULT_CONFIG
// the core's whole state, in the session's state.
const CORE = { plugin: 'agent-keepalive', key: 'core' } as const
// the events held for pings the core cannot name yet, in the session's state.
const HELD = { plugin: 'agent-keepalive', key: 'held' } as const
// the calibration, in the plugin's store, across sessions.
const CALIBRATION_KEY = 'calibration'
// a log file keeps its last lines, this many.
const LOG_LINES = 5000
// log files older than this are removed at a session's start, where the
// engine offers $.fs.remove.
const LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
// how many times a new copy tries to take the session's state at its start,
// when another write beats it each time.
const CLAIM_TRIES = 3
// what a ping's tool call is told, the reason a ping's report is consumed
// with, and the toast of a failed log write: fixed text, nobody's message.
const NO_TOOLS = 'agent-keepalive: a keepalive ping uses no tools'
const CONSUMED = 'agent-keepalive: keepalive ping'
const WRITE_FAILED = 'agent-keepalive could not write its log; it keeps working'

type Held = NonNullable<PluginState['agent-keepalive']['held']>
type PingEvent = Held['agents'][string][number]
type Effort = TurnStepInput['effort']
type Delivered = { answer: 'pass' | 'end'; logs: LogRecord[] }

// -- the module's state. a reload starts it over; $.state and $.store stay --

// the core's state; null until the session starts.
let core: CoreState | null = null
// this plugin's name, as an agent row's spawnedBy and next.origin carry it.
let pluginName = 'agent-keepalive'
let tickTimer: Timer | null = null
let isTicking = false
// each session start counts one: a spawn's answer from before it is not this session's.
let epoch = 0
// the agent rows of the latest tick, for the status line.
let lastAgents: AgentView[] = []
// every agent known to be one of this plugin's pings: a spawn's answer, a
// row whose spawnedBy names the plugin, an event that was judged a ping's.
const knownPings = new Set<string>()
// the owned agents whose step at index 0 went on to the engine: one request
// for each, whatever its turn.
const passed = new Set<string>()
// the launches of this copy whose spawn has not answered yet, by the core's
// key, with the helper's effort for the ping's first step. not kept across a
// reload.
const waiting = new Map<string, { helperId: string; effort?: Effort }>()
// the helper's effort for each ping, by its id once it is mapped. not kept
// across a reload.
const effortByPing = new Map<string, Effort>()
// the core's events of owned agents whose id the core does not know, by agent
// id, in the order they came: delivered once the spawn's answer or a tick maps
// the id. kept in $.state.
const held = new Map<string, PingEvent[]>()
// each agent's tool calls in progress, oldest first: names and numbers only.
const toolsInProgress = new Map<string, PendingTool[]>()
// where the log goes; null when the engine gives no plugin data folder.
let logFolder: string | null = null
let logPath: string | null = null
// the writes of the log, and of the state, one at a time.
let logQueue: Promise<void> = Promise.resolve()
let stateQueue: Promise<void> = Promise.resolve()
// what $.state and $.store last took, as JSON: an unchanged value is not set again.
let savedState: string | null = null
let savedHeld: string | null = null
let savedCalibration: string | null = null
// the versions of the values in $.state that this copy last read or wrote: it
// writes only on them.
let coreVersion = 0
let heldVersion = 0
// true once a write of this copy's was refused: a newer copy took the
// session's state, and this one writes it no more.
let isReplaced = false
// true from a session end that goes on under a new id (/clear, resume) until
// the wiring takes the new id.
let isSessionChanging = false
let isWriteToastShown = false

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
  epoch++
  pluginName = $.plugin.name
  const session = await $.session.id()
  const env = await $.process.hookEnv()
  const data = env.CLAUDE_PLUGIN_DATA
  logFolder = data === undefined || data === '' ? null : `${data}/logs`
  logPath = logFolder === null ? null : `${logFolder}/${session}.jsonl`
  const stored = await $.store.get(CALIBRATION_KEY).catch(() => undefined)
  const calibration = isCalibration(stored) ? stored : undefined
  savedCalibration = calibration === undefined ? null : JSON.stringify(calibration)
  waiting.clear()
  passed.clear()
  effortByPing.clear()
  isReplaced = false
  isSessionChanging = false
  await claimState($, session, calibration)
  // another copy holds the session's state: this one sits the session out.
  if (core === null || isReplaced) return
  for (const ping of Object.values(core.pings)) if (ping.pingId !== undefined) knownPings.add(ping.pingId)
  for (const id of held.keys()) knownPings.add(id)
  // events held for an id the core already maps: an old copy mapped it and
  // was reloaded before it wrote what it delivered.
  const logs = deliverMapped()
  pruneHeld()
  tickTimer = $.clock.every(CONFIG.tickMs, () => void onTick($))
  await commit($, logs)
  if (logFolder !== null) void removeOldLogs($, logFolder)
}

// reads the session's state, resumes it when it is this session's, and writes
// it at once on the version read: from then on, a write of an older copy of
// the plugin, on the version it last saw, is refused.
async function claimState($: EngineInterface, session: string, calibration: Calibration | undefined) {
  for (let tries = 0; tries < CLAIM_TRIES; tries++) {
    const read = await $.state.get(CORE)
    const readHeld = await $.state.get(HELD)
    // a state from another session is not resumed: the session starts afresh,
    // with the stored calibration.
    const value = read.value
    const resumed = isResumable(value, session) ? value : null
    const state = resumed ?? initialState(session, calibration, CONFIG)
    core = state
    held.clear()
    if (resumed !== null) for (const [id, events] of heldOf(readHeld.value, session)) held.set(id, events)
    heldVersion = readHeld.version
    savedHeld = JSON.stringify(heldValue(session))
    let result: StateSetResult
    try {
      result = await $.state.set(CORE, state, { ifVersion: read.version })
    } catch {
      // the engine did not take the write: the next save tries again on this version.
      coreVersion = read.version
      savedState = null
      return
    }
    if (isLanded(result)) {
      coreVersion = versionAfter(result, read.version)
      savedState = JSON.stringify(state)
      return
    }
  }
  // another write beat each try: another copy holds the state.
  replaced()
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

// the held events of a value in $.state, when it is this session's: each
// agent's events that have their shape, in their order.
function heldOf(value: unknown, session: string): [string, PingEvent[]][] {
  if (typeof value !== 'object' || value === null) return []
  const v = value as Record<string, unknown>
  if (v.session !== session || typeof v.agents !== 'object' || v.agents === null) return []
  const out: [string, PingEvent[]][] = []
  for (const [id, events] of Object.entries(v.agents as Record<string, unknown>)) {
    if (!Array.isArray(events)) continue
    const kept = events.filter(isPingEvent)
    if (kept.length > 0) out.push([id, kept])
  }
  return out
}

function isPingEvent(value: unknown): value is PingEvent {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (!Number.isFinite(v.at)) return false
  if (v.kind === 'step') return Number.isFinite(v.index)
  if (v.kind === 'result') return Number.isFinite(v.serverToolUses) && (v.usage === null || typeof v.usage === 'object')
  return v.kind === 'end' && (v.status === 'completed' || v.status === 'failed' || v.status === 'stopped')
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

// -- the session's end, and a session id that changes within the process --

// a /clear or an in-process resume ends the session and goes on under a new
// id, with no session.start: the wiring keeps its state and takes the new id.
const sessionEnded: Hook<'session.end'> = async ($, e, next) => {
  const result = await next(e)
  if (e.reason === 'clear' || e.reason === 'resume') {
    isSessionChanging = true
    try {
      await followSession($)
    } catch {
      // the id is read again at the next tick.
    }
  }
  return result
}

// compares $.session.id() with the state's session. on a difference: the
// state takes the new id, the log moves to its file, and the state is saved on
// the version $.state stands at now (the host may have reset it).
async function followSession($: EngineInterface) {
  if (core === null || isReplaced) return
  const id = await $.session.id()
  if (core === null || typeof id !== 'string' || id === '' || id === core.session) return
  adoptSession(id)
  stateQueue = stateQueue
    .then(async () => {
      await rereadVersions($)
      await saveNow($)
    })
    .catch(() => undefined)
  await stateQueue
}

function adoptSession(id: string) {
  if (core === null) return
  isSessionChanging = false
  core = { ...core, session: id }
  logPath = logFolder === null ? null : `${logFolder}/${id}.jsonl`
}

async function rereadVersions($: EngineInterface) {
  coreVersion = (await $.state.get(CORE)).version
  heldVersion = (await $.state.get(HELD)).version
  savedState = null
  savedHeld = null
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
  try {
    await followSession($)
  } catch {
    // the id is read again at the next tick.
  }
  const now = await $.clock.now()
  const list = await $.agent.list()
  const limits = await $.agent.limits()
  if (core === null) return
  for (const info of list) if (info.spawnedBy === pluginName) knownPings.add(info.id)
  const agents = list.map(viewOf)
  lastAgents = agents
  const out = tick(core, { now, agents, depthLimit: limits.depth, config: CONFIG })
  core = out.state
  // the pings the tick mapped from the list: their held events, in order.
  const logs = [...out.logs, ...deliverMapped()]
  pruneHeld()
  // noted before any await, so that a held first step can tell its launch.
  for (const launch of out.launches) waiting.set(launch.key, { helperId: launch.helperId, effort: launch.effort as Effort })
  // the state first: a reload from here on keeps the pings in flight.
  await commit($, logs)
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
  if (Number.isFinite(info.startTime)) view.startTime = info.startTime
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
  // the session start the launch is of: a later one begins afresh.
  const mine = epoch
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
  const result = answer as { deny?: unknown; agentId?: unknown } | undefined
  const pingId = typeof result?.deny !== 'string' && typeof result?.agentId === 'string' && result.agentId !== '' ? result.agentId : null
  // a ping of this plugin's in any case: its events are bounded and its report consumed.
  if (pingId !== null) knownPings.add(pingId)
  if (mine !== epoch) return
  const effort = waiting.get(launch.key)?.effort
  waiting.delete(launch.key)
  if (pingId !== null && effort !== undefined) effortByPing.set(pingId, effort)
  const at = await $.clock.now()
  // from here to the commit nothing awaits: no event of the ping comes between.
  if (core === null || mine !== epoch) return
  const logs: LogRecord[] = []
  if (typeof result?.deny === 'string') {
    const r = launchFailed(core, { key: launch.key, reason: 'launch-denied', at, config: CONFIG })
    core = r.state
    logs.push(...r.logs)
  } else if (pingId !== null) {
    const r = launched(core, { key: launch.key, pingId, at, config: CONFIG })
    core = r.state
    logs.push(...r.logs)
    // the events that came before the spawn answered, in the order they came.
    logs.push(...deliverMapped())
  } else {
    // a spawn result with neither an agent id nor a refusal.
    const r = launchFailed(core, { key: launch.key, reason: 'launch-error', at, config: CONFIG })
    core = r.state
    logs.push(...r.logs)
  }
  pruneHeld()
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

const pingOf = (agentId: string): PingState | undefined =>
  core === null ? undefined : Object.values(core.pings).find(p => p.pingId === agentId)

const isMapped = (agentId: string): boolean => pingOf(agentId) !== undefined

// a ping in flight that has no id yet: events of an id the core does not know may be its.
const hasUnmapped = (): boolean => core !== null && Object.values(core.pings).some(p => p.pingId === undefined)

// true once the agent's step at index 0 went on: in this copy, or as the core
// or the held events in $.state show it.
function hasPassed(agentId: string): boolean {
  if (passed.has(agentId)) return true
  const ping = pingOf(agentId)
  if (ping !== undefined && (ping.requestAt !== undefined || ping.measured)) return true
  return (held.get(agentId) ?? []).some(event => event.kind === 'step' && event.index === 0)
}

const byIndex = (event: PingEvent): 'pass' | 'end' => (event.kind === 'step' && event.index > 0 ? 'end' : 'pass')

// hands a ping's event to the core now, or holds it while the core does not
// know its id and a ping in flight has none yet. a step's answer is by its
// index alone while it is held.
function toCore(agentId: string, event: PingEvent): Delivered {
  if (core === null) return { answer: byIndex(event), logs: [] }
  if (isMapped(agentId) || !hasUnmapped()) return deliver(agentId, event)
  held.set(agentId, [...(held.get(agentId) ?? []), event])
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

// the held events of each id the core maps now, each id's in the order they came.
function deliverMapped(): LogRecord[] {
  const logs: LogRecord[] = []
  for (const agentId of [...held.keys()]) if (isMapped(agentId)) logs.push(...deliverHeld(agentId))
  // a ping a tick mapped takes the effort of its launch, while the launch waits.
  if (core !== null) {
    for (const ping of Object.values(core.pings)) {
      const effort = waiting.get(ping.key)?.effort
      if (ping.pingId !== undefined && effort !== undefined && !effortByPing.has(ping.pingId)) effortByPing.set(ping.pingId, effort)
    }
  }
  return logs
}

function deliverHeld(agentId: string): LogRecord[] {
  const events = held.get(agentId)
  if (events === undefined) return []
  held.delete(agentId)
  const logs: LogRecord[] = []
  for (const event of events) logs.push(...deliver(agentId, event).logs)
  return logs
}

// with no ping in flight left without an id (each was mapped, or reached its
// deadline), the events still held belong to no ping in flight: dropped.
function pruneHeld() {
  if (held.size > 0 && !hasUnmapped()) held.clear()
}

// the effort of a held first step: its launch's, when the launch can be told.
// one launch waiting for its spawn's answer, and not mapped; or the agent's
// own row in the list, whose parentId has one such launch.
async function heldEffort($: EngineInterface, agentId: string): Promise<Effort | undefined> {
  const open = [...waiting].filter(([key]) => isUnmappedLaunch(key)).map(([, launch]) => launch)
  if (open.length === 1) return open[0]?.effort
  if (open.length === 0) return undefined
  const list = await $.agent.list()
  const info = list.find(one => one.id === agentId)
  if (info === undefined || info.spawnedBy !== pluginName || info.parentId === undefined) return undefined
  const ofParent = open.filter(launch => launch.helperId === info.parentId)
  return ofParent.length === 1 ? ofParent[0]?.effort : undefined
}

const isUnmappedLaunch = (key: string): boolean =>
  core !== null && Object.prototype.hasOwnProperty.call(core.pings, key) && core.pings[key]?.pingId === undefined

// one request: the first step of an owned agent goes on to the engine once,
// at the helper's effort when it is known; every later one, at any index or in
// any turn, is answered here, with no request. the bound holds by the index
// and the agents passed even when the bookkeeping fails.
const stepped: Hook<'turn.step'> = async function* ($, e, next) {
  const agentId = e.agentId
  if (!isOwnPing(agentId, next.origin)) return yield* next(e)
  let answer: 'pass' | 'end' = e.index === 0 && !hasPassed(agentId) ? 'pass' : 'end'
  // noted before any await: a second turn's step that comes meanwhile is ended.
  if (answer === 'pass') passed.add(agentId)
  let effort = effortByPing.get(agentId)
  if (answer === 'pass') {
    try {
      if (isSessionChanging) await followSession($)
      const at = await $.clock.now()
      answer = toCore(agentId, { kind: 'step', index: e.index, at }).answer
      // a held step is in $.state before its request goes.
      await save($)
    } catch {
      // the clock did not answer: the core learns nothing of this step.
    }
  }
  if (answer === 'pass' && effort === undefined && !isMapped(agentId)) {
    try {
      effort = await heldEffort($, agentId)
    } catch {
      // the list did not answer: the step goes at the engine's own effort.
    }
  }
  if (answer === 'end') {
    const ended: TurnStepResult = { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
    return ended
  }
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
    if (isSessionChanging) await followSession($)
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
  for (let tries = 0; tries < 2 && core !== null && !isReplaced; tries++) {
    if (await writeState($, core)) break
    // refused. where the session id changed, or a session end that goes on
    // under a new id was seen (the host may reset the state at the change),
    // the state is saved again on the version that stands, under the new id
    // once $.session.id() gives it. otherwise a newer copy took the state, and
    // this one writes it no more.
    const id = await $.session.id()
    const isNewId = core !== null && typeof id === 'string' && id !== '' && id !== core.session
    if (tries > 0 || core === null || (!isNewId && !isSessionChanging)) {
      replaced()
      break
    }
    if (isNewId) adoptSession(id)
    await rereadVersions($)
  }
  await writeCalibration($)
}

// a newer copy holds the session's state: this one writes it no more, and
// ticks no more (a reload stops its timer in any case).
function replaced() {
  isReplaced = true
  tickTimer?.cancel()
  tickTimer = null
}

// the core's state, then the held events, each on the version this copy last
// read or wrote. the core's state is written whenever either changed: its
// version tells whether this copy still holds the session's state. false when
// that write was refused.
async function writeState($: EngineInterface, state: CoreState): Promise<boolean> {
  const text = JSON.stringify(state)
  const value = heldValue(state.session)
  const heldText = JSON.stringify(value)
  const isHeldChanged = heldText !== savedHeld
  if (text !== savedState || isHeldChanged) {
    const result = await $.state.set(CORE, state, { ifVersion: coreVersion })
    if (!isLanded(result)) return false
    coreVersion = versionAfter(result, coreVersion)
    savedState = text
  }
  if (!isHeldChanged) return true
  let result = await $.state.set(HELD, value, { ifVersion: heldVersion })
  if (!isLanded(result)) {
    // this copy holds the core's state, just written: the held events' version
    // moved by a host's reset, or by an older copy before its core write was
    // refused. read it again and write on it, once; else the next save tries.
    heldVersion = (await $.state.get(HELD)).version
    result = await $.state.set(HELD, value, { ifVersion: heldVersion })
    if (!isLanded(result)) return true
  }
  heldVersion = versionAfter(result, heldVersion)
  savedHeld = heldText
  return true
}

function heldValue(session: string): Held {
  const agents: Held['agents'] = {}
  for (const [id, events] of held) Object.defineProperty(agents, id, { value: [...events], enumerable: true, writable: true, configurable: true })
  return { session, agents }
}

const isLanded = (result: unknown): boolean =>
  typeof result !== 'object' || result === null || (result as { isSet?: unknown }).isSet !== false

const versionAfter = (result: unknown, before: number): number => {
  const version = typeof result === 'object' && result !== null ? (result as { version?: unknown }).version : undefined
  return typeof version === 'number' && Number.isFinite(version) ? version : before + 1
}

// the calibration, when it changed: written with the earlier of the stored
// ping time and the session's, so the stored one never moves later; the
// samples are the session's own. when the stored one cannot be read, nothing
// is written: the next save tries again.
async function writeCalibration($: EngineInterface) {
  const state = core
  if (state === null) return
  const own = state.calibration
  const text = JSON.stringify(own)
  if (text === savedCalibration) return
  let stored: unknown
  try {
    stored = await $.store.get(CALIBRATION_KEY)
  } catch {
    return
  }
  const value = isCalibration(stored) && stored.pingAfterMs < own.pingAfterMs ? { ...own, pingAfterMs: stored.pingAfterMs } : own
  await $.store.set(CALIBRATION_KEY, value)
  savedCalibration = text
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
  on('session.end', sessionEnded)
  on('turn.step', stepped)
  on('tool.call', toolCalled)
  on('agent.report', reported)
  on('ui.render', { component: 'StatusLine' }, statusDrawn)
}

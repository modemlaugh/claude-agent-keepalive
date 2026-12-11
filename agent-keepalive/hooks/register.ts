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
  mergeUnshared,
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
// the events held for pings the core cannot name yet, the events an old copy
// handed over after a reload, and the ids whose index 0 passed, in the
// session's state.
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
// how many times a write of the held events is read again and tried again,
// when another copy's write beats it each time: this copy's own, and a
// replaced copy's hand-over.
const HELD_TRIES = 3
const HAND_TRIES = 5
// how many of the ids whose index 0 passed are kept: the latest.
const PASSED_KEPT = 500
// what a ping's tool call is told, the reason a ping's report is consumed
// with, and the toast of a failed log write: fixed text, nobody's message.
const NO_TOOLS = 'agent-keepalive: a keepalive ping uses no tools'
const CONSUMED = 'agent-keepalive: keepalive ping'
const WRITE_FAILED = 'agent-keepalive could not write its log; it keeps working'

type Held = NonNullable<PluginState['agent-keepalive']['held']>
type PingEvent = Held['agents'][string][number]
type HeldLaunch = NonNullable<Held['launches']>[number]
type Effort = TurnStepInput['effort']
type Delivered = { answer: 'pass' | 'end'; logs: LogRecord[] }
// what a replaced copy hands over: an event of an owned agent, or a spawn's answer.
type Handed = { agentId: string; event: PingEvent } | { launch: HeldLaunch }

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
// the owned agents whose step at index 0 went on to the engine, oldest first:
// one request for each, whatever its turn. kept in $.state, the latest
// PASSED_KEPT.
const passed = new Set<string>()
// Reservations are separate from evidence imported from another copy.
const reserved = new Set<string>()
// the launches of this copy whose spawn has not answered yet, by the core's
// key, with the helper's effort for the ping's first step. not kept across a
// reload.
const waiting = new Map<string, { helperId: string; effort?: Effort }>()
// the helper's effort for each ping, by its id once it is mapped. not kept
// across a reload.
const effortByPing = new Map<string, Effort>()
// the core's events of owned agents whose id the core does not know, by agent
// id, in the order they came: delivered once the spawn's answer or a tick maps
// the id. with them, the events an old copy handed over, each in its place by
// time. kept in $.state.
const held = new Map<string, PingEvent[]>()
// the spawns' answers an old copy handed over: applied at the next tick.
let heldLaunches: HeldLaunch[] = []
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
let savedCalibration: string | null = null
// the held events as this copy last read or wrote them in $.state: what
// another copy added since is told from it.
let heldBase: Held = { session: '', agents: {} }
// the versions of the values in $.state that this copy last read or wrote: it
// writes only on them.
let coreVersion = 0
let heldVersion = 0
// true once a write of this copy's was refused and a core state stood: a newer
// copy took the session's state. this one writes no log line and no core
// state, launches and stops nothing, and does not tick: it hands the events
// that still reach it over in the held events.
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
  const calibration = isCalibration(stored) ? { ...stored } : undefined
  if (calibration?.unshared !== undefined) calibration.unshared = mergeUnshared(undefined, calibration.unshared, { now: await $.clock.now(), config: CONFIG })
  savedCalibration = calibration === undefined ? null : JSON.stringify(calibration)
  waiting.clear()
  passed.clear()
  reserved.clear()
  effortByPing.clear()
  isReplaced = false
  isSessionChanging = false
  await claimState($, session, calibration)
  // another copy holds the session's state: this one sits the session out.
  if (core === null || isReplaced) return
  if (core.calibration.unshared !== undefined || calibration?.unshared !== undefined) {
    core.calibration.unshared = mergeUnshared(core.calibration.unshared, calibration?.unshared, { now: await $.clock.now(), config: CONFIG })
  }
  for (const ping of Object.values(core.pings)) if (ping.pingId !== undefined) knownPings.add(ping.pingId)
  for (const id of held.keys()) knownPings.add(id)
  for (const answered of heldLaunches) if (answered.agentId !== undefined) knownPings.add(answered.agentId)
  for (const id of passed) knownPings.add(id)
  // events held for an id the core already maps (an old copy mapped it and
  // was reloaded before it wrote what it delivered), and what an old copy
  // handed over.
  await importUnshared($, await $.clock.now())
  await pullHeld($)
  const logs = deliverHanded()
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
    const kept = resumed === null ? null : parseHeld(readHeld.value, session)
    setHeld(kept ?? emptyHeld(session))
    heldBase = kept ?? emptyHeld(session)
    heldVersion = readHeld.version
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

// the held events of a value in $.state, when it is the session's (any
// session's, for null): each agent's events, the spawns' answers and the ids
// passed that have their shape, in their order. null for no such value.
function parseHeld(value: unknown, session: string | null): Held | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (typeof v.session !== 'string' || (session !== null && v.session !== session)) return null
  const out: Held = { session: v.session, agents: {} }
  if (typeof v.agents === 'object' && v.agents !== null) {
    for (const [id, events] of Object.entries(v.agents as Record<string, unknown>)) {
      if (!Array.isArray(events)) continue
      const kept = events.filter(isPingEvent)
      if (kept.length > 0) setOwn(out.agents, id, kept)
    }
  }
  const launches = Array.isArray(v.launches) ? v.launches.filter(isHeldLaunch) : []
  if (launches.length > 0) out.launches = launches
  const ids = Array.isArray(v.passed) ? v.passed.filter((id): id is string => typeof id === 'string') : []
  if (ids.length > 0) out.passed = ids.slice(-PASSED_KEPT)
  return out
}

const emptyHeld = (session: string): Held => ({ session, agents: {} })

function isHeldLaunch(value: unknown): value is HeldLaunch {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (typeof v.key !== 'string' || !Number.isFinite(v.at)) return false
  if (typeof v.agentId === 'string') return v.agentId !== '' && v.reason === undefined
  return v.agentId === undefined && (v.reason === 'launch-denied' || v.reason === 'launch-error')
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
// state takes the new id, the log moves to its file, and the state is saved.
// the host may have reset the state at the change: a refused write is read
// again, and saved again on the version that stands when no core state stands
// (saveNow).
async function followSession($: EngineInterface) {
  if (core === null || isReplaced) return
  const id = await $.session.id()
  if (core === null || isReplaced || typeof id !== 'string' || id === '' || id === core.session) return
  adoptSession(id)
  await save($)
}

function adoptSession(id: string) {
  if (core === null) return
  isSessionChanging = false
  core = { ...core, session: id }
  logPath = logFolder === null ? null : `${logFolder}/${id}.jsonl`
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
  if (isReplaced) return
  try {
    await followSession($)
  } catch {
    // the id is read again at the next tick.
  }
  const now = await $.clock.now()
  const list = await $.agent.list()
  const limits = await $.agent.limits()
  // Import before reading held events; delivery follows that read without another await.
  await importUnshared($, now)
  await pullHeld($)
  if (core === null || isReplaced) return
  for (const info of list) if (info.spawnedBy === pluginName) knownPings.add(info.id)
  const agents = list.map(viewOf)
  lastAgents = agents
  // the spawns' answers an old copy handed over, and the held events of each
  // id the core knows, in order, before the tick checks the deadlines.
  const handed = deliverHanded(true)
  const out = tick(core, { now, agents, depthLimit: limits.depth, config: CONFIG })
  core = out.state
  // the pings the tick mapped from the list: their held events, in order.
  const logs = [...handed, ...out.logs, ...deliverMapped(true)]
  pruneHeld()
  // noted before any await, so that a held first step can tell its launch.
  for (const launch of out.launches) waiting.set(launch.key, { helperId: launch.helperId, effort: launch.effort as Effort })
  // the state first: a reload from here on keeps the pings in flight. a copy
  // whose write was refused because another copy took the state launches and
  // stops nothing: the other copy's tick does.
  if (!(await commit($, logs))) return
  // neither waits on the other, and neither holds up the next tick.
  for (const id of out.stops) void stopPing($, id)
  for (const launch of out.launches) void launchPing($, launch)
}

function viewOf(info: AgentInfo): AgentView {
  const view: AgentView = {
    id: info.id,
    type: info.type,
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
  if (isReplaced) return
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
  try {
    const at = await $.clock.now()
    await importUnshared($, at)
    await pullHeld($)
    // from here to the commit nothing awaits: no event of the ping comes between.
    if (core === null || mine !== epoch) return
    // a spawn result with neither an agent id nor a refusal is a launch-error.
    const answered: HeldLaunch =
      typeof result?.deny === 'string'
        ? { key: launch.key, at, reason: 'launch-denied' }
        : pingId !== null
          ? { key: launch.key, at, agentId: pingId }
          : { key: launch.key, at, reason: 'launch-error' }
    // a replaced copy hands the answer over to the copy that holds the state.
    if (isReplaced) return await handOver($, [{ launch: answered }])
    const logs = applyLaunch(answered)
    // the events that came before the spawn answered, in the order they came.
    if (pingId !== null) logs.push(...deliverMapped())
    pruneHeld()
    if (!(await commit($, logs))) await handOver($, [{ launch: answered }])
  } catch {
    // This copy can no longer reach the engine: the list or deadline covers the ping.
  }
}

// the core learns a spawn's answer: the launch's agent id, or its failure.
function applyLaunch(answered: HeldLaunch): LogRecord[] {
  if (core === null) return []
  const { key, at } = answered
  const r =
    answered.agentId !== undefined
      ? launched(core, { key, pingId: answered.agentId, at, config: CONFIG })
      : launchFailed(core, { key, reason: answered.reason ?? 'launch-error', at, config: CONFIG })
  core = r.state
  return [...r.logs]
}

async function stopPing($: EngineInterface, id: string) {
  if (isReplaced) return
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
// or the held events and the ids passed in $.state show it.
function hasPassed(agentId: string): boolean {
  if (passed.has(agentId)) return true
  const ping = pingOf(agentId)
  if (ping !== undefined && (ping.requestAt !== undefined || ping.measured)) return true
  return (held.get(agentId) ?? []).some(event => event.kind === 'step' && event.index === 0)
}

// an id whose index 0 went on: the latest PASSED_KEPT are kept.
function notePassed(agentId: string) {
  passed.delete(agentId)
  passed.add(agentId)
  for (const id of passed) {
    if (passed.size <= PASSED_KEPT) break
    passed.delete(id)
  }
}

const byIndex = (event: PingEvent): 'pass' | 'end' => (event.kind === 'step' && event.index > 0 ? 'end' : 'pass')

// hands a ping's event to the core now, or holds it while the core does not
// know its id and a ping in flight has none yet. a step's answer is by its
// index alone while it is held. what an old copy handed over came before: it
// goes to the core first, where it can.
function toCore(agentId: string, event: PingEvent): Delivered {
  if (core === null) return { answer: byIndex(event), logs: [] }
  // Join the ordered list before any drain can deliver earlier events.
  if (held.has(agentId) || (event.kind === 'end' && !pingOf(agentId)?.measured)) {
    held.set(agentId, byTime(held.get(agentId) ?? [], event))
    return { answer: byIndex(event), logs: deliverHanded() }
  }
  const logs = deliverHanded()
  if (isMapped(agentId) || !hasUnmapped()) {
    const r = deliver(agentId, event)
    return { answer: r.answer, logs: [...logs, ...r.logs] }
  }
  held.set(agentId, byTime(held.get(agentId) ?? [], event))
  return { answer: byIndex(event), logs }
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

// what an old copy handed over: each spawn's answer whose launch still waits
// for its id (the others are dropped), then the held events of each id the
// core maps now.
function deliverHanded(includeDeferred = false): LogRecord[] {
  const logs: LogRecord[] = []
  const answers = heldLaunches
  heldLaunches = []
  for (const answered of answers) if (isUnmappedLaunch(answered.key)) logs.push(...applyLaunch(answered))
  logs.push(...deliverMapped(includeDeferred))
  return logs
}

// the held events of each id the core maps now, each id's in the order they came.
function deliverMapped(includeDeferred = false): LogRecord[] {
  const logs: LogRecord[] = []
  for (const agentId of [...held.keys()]) if (isMapped(agentId)) logs.push(...deliverHeld(agentId, includeDeferred))
  // a ping a tick mapped takes the effort of its launch, while the launch waits.
  if (core !== null) {
    for (const ping of Object.values(core.pings)) {
      const effort = waiting.get(ping.key)?.effort
      if (ping.pingId !== undefined && effort !== undefined && !effortByPing.has(ping.pingId)) effortByPing.set(ping.pingId, effort)
    }
  }
  return logs
}

function deliverHeld(agentId: string, includeDeferred = false): LogRecord[] {
  const events = held.get(agentId)
  if (events === undefined) return []
  // An unmeasured end waits unless a result precedes the first end.
  // Decide on the whole ordered list, including a report's current end.
  const firstEnd = events.findIndex(event => event.kind === 'end')
  const resultBeforeEnd = events.slice(0, firstEnd).some(event => event.kind === 'result')
  if (!includeDeferred && firstEnd >= 0 && !pingOf(agentId)?.measured && !resultBeforeEnd) return []
  held.delete(agentId)
  const logs: LogRecord[] = []
  for (const event of events) logs.push(...deliver(agentId, event).logs)
  return logs
}

// Once every launch has an id, drop events only for pings no longer in
// flight. Mapped pings can still have reports waiting for the next tick.
function pruneHeld() {
  if (!hasUnmapped()) for (const id of held.keys()) if (!isMapped(id)) held.delete(id)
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
  let answer: 'pass' | 'end' = e.index === 0 && !reserved.has(agentId) && !hasPassed(agentId) ? 'pass' : 'end'
  // noted before any await: a second turn's step that comes meanwhile is ended.
  if (answer === 'pass') reserved.add(agentId)
  if (answer === 'pass') {
    try {
      if (isSessionChanging) await followSession($)
      const event: PingEvent = { kind: 'step', index: e.index, at: await $.clock.now() }
      // the step, held or delivered, and its id among those passed, are in
      // $.state before its request goes: in the core's state and the held
      // events, or handed over by a replaced copy.
      await importUnshared($, event.at)
      await pullHeld($)
      // A replaced copy also reads the standing evidence before passing.
      const read = await $.state.get(HELD)
      const standing = parseHeld(read.value, null)
      const blocked = hasPassed(agentId) || (standing?.passed ?? []).includes(agentId) ||
        [...(held.get(agentId) ?? []), ...(standing === null ? [] : ownOf(standing.agents, agentId) ?? [])].some(one => one.kind === 'end' || (one.kind === 'step' && one.index === 0))
      if (blocked) answer = 'end'
      else {
        notePassed(agentId)
        if (!isReplaced) {
          const delivered = toCore(agentId, event)
          answer = delivered.answer
          await commit($, delivered.logs)
        }
        if (isReplaced) await handOver($, [{ agentId, event }])
      }
    } catch {
      // the clock did not answer: the core learns nothing of this step.
    }
    reserved.delete(agentId)
  }
  if (answer === 'pass') notePassed(agentId)
  // read after the awaits: the spawn's answer may have come meanwhile.
  let effort = effortByPing.get(agentId)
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
    const event: PingEvent = {
      kind: 'result',
      at: await $.clock.now(),
      usage: (result.usage ?? null) as Usage | null,
      serverToolUses: result.serverToolUses?.length ?? 0,
    }
    // a replaced copy, or one whose write is refused here, hands it over.
    if (!isReplaced) {
      await importUnshared($, event.at)
      await pullHeld($)
    }
    if (isReplaced || !(await commit($, toCore(agentId, event).logs))) await handOver($, [{ agentId, event }])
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
    const event: PingEvent = { kind: 'end', status: e.status, at: await $.clock.now() }
    // a replaced copy, or one whose write is refused here, hands it over.
    if (!isReplaced) {
      await importUnshared($, event.at)
      await pullHeld($)
    }
    const logs = isReplaced ? [] : toCore(e.agentId, event).logs
    if (isReplaced || !(await commit($, logs))) await handOver($, [{ agentId: e.agentId, event }])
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
// changed, and then, while this copy holds the session's state, the core's
// records to the log. false when this copy is replaced: its records are not
// written, and the caller hands its event over.
async function commit($: EngineInterface, logs: readonly LogRecord[]): Promise<boolean> {
  await save($)
  if (isReplaced) return false
  await writeLog($, logs)
  return true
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
    // refused: what stands now tells who moved the version. a core state that
    // stands is another copy's, which holds the session's state from now on.
    const standing = await $.state.get(CORE)
    if (isStanding(standing.value)) {
      replaced()
      break
    }
    // no core state stands: the host cleared the session's state (a /clear, a
    // resume). saved again on the version that stands, under the new id once
    // $.session.id() gives it.
    coreVersion = standing.version
    savedState = null
    try {
      const id = await $.session.id()
      if (core !== null && typeof id === 'string' && id !== '' && id !== core.session) adoptSession(id)
    } catch {
      // the id is read again at the next tick.
    }
  }
  if (!isReplaced) await writeCalibration($)
}

const isStanding = (value: unknown): boolean => value !== undefined && value !== null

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
  const isHeldChanged = JSON.stringify(heldValue(state.session)) !== JSON.stringify(heldBase)
  if (text !== savedState || isHeldChanged) {
    const result = await $.state.set(CORE, state, { ifVersion: coreVersion })
    if (!isLanded(result)) return false
    coreVersion = versionAfter(result, coreVersion)
    savedState = text
  }
  if (isHeldChanged) await writeHeld($, state.session)
  return true
}

// the held events, on the version this copy last read or wrote, after this
// copy's write of the core's state landed. a refused write is read again: what
// another copy added since (an old copy's hand-over, a new copy's own held
// events) or the host's clearing is taken in, never written over, and the
// value is written again on the version that stands. when every try is beaten,
// the next save tries again.
async function writeHeld($: EngineInterface, session: string) {
  for (let tries = 0; tries < HELD_TRIES; tries++) {
    const value = heldValue(session)
    const result = await $.state.set(HELD, value, { ifVersion: heldVersion })
    if (isLanded(result)) {
      heldVersion = versionAfter(result, heldVersion)
      heldBase = value
      return
    }
    takeHeld(await $.state.get(HELD), session)
  }
}

// at each tick, and before an event of a ping goes to the core: the held
// events as $.state holds them now, when another copy added to them since this
// copy last read or wrote them. in turn with this copy's writes.
function pullHeld($: EngineInterface): Promise<void> {
  stateQueue = stateQueue.then(() => pullHeldNow($)).catch(() => undefined)
  return stateQueue
}

async function pullHeldNow($: EngineInterface) {
  if (core === null || isReplaced) return
  const read = await $.state.get(HELD)
  if (core === null || isReplaced || read.version === heldVersion) return
  takeHeld(read, core.session)
}

// takes in what another copy added to the held events since this copy last
// read or wrote them (a held value that is gone was cleared by the host: this
// copy's own are written again).
function takeHeld(read: { value: unknown; version: number }, session: string) {
  const value = parseHeld(read.value, null)
  if (value !== null) takeIn(value, heldBase)
  heldBase = value ?? emptyHeld(session)
  heldVersion = read.version
}

// each event, spawn's answer and id passed in `value` that `base` does not
// hold: an event takes its place among this copy's held events by its time.
function takeIn(value: Held, base: Held) {
  for (const [id, events] of Object.entries(value.agents)) {
    const left = (ownOf(base.agents, id) ?? []).map(one => JSON.stringify(one))
    for (const event of events) {
      const at = left.indexOf(JSON.stringify(event))
      if (at >= 0) {
        left.splice(at, 1)
        continue
      }
      held.set(id, byTime(held.get(id) ?? [], event))
      knownPings.add(id)
    }
  }
  const leftLaunches = (base.launches ?? []).map(one => JSON.stringify(one))
  for (const answered of value.launches ?? []) {
    const at = leftLaunches.indexOf(JSON.stringify(answered))
    if (at >= 0) {
      leftLaunches.splice(at, 1)
      continue
    }
    heldLaunches.push({ ...answered })
    if (answered.agentId !== undefined) knownPings.add(answered.agentId)
  }
  const basePassed = new Set(base.passed ?? [])
  for (const id of value.passed ?? []) {
    if (basePassed.has(id) || passed.has(id)) continue
    notePassed(id)
    knownPings.add(id)
  }
}

// a copy of `events` with `event` in its place by time: after each event that
// came before it, or at the same time and earlier in a ping's life.
const RANK: Record<PingEvent['kind'], number> = { step: 0, result: 1, end: 2 }
function byTime(events: readonly PingEvent[], event: PingEvent): PingEvent[] {
  const out = [...events]
  let at = out.length
  for (; at > 0; at--) {
    const before = out[at - 1]
    if (before === undefined || before.at < event.at || (before.at === event.at && RANK[before.kind] <= RANK[event.kind])) break
  }
  out.splice(at, 0, event)
  return out
}

// this copy's held events, spawns' answers and ids passed, as $.state keeps them.
function heldValue(session: string): Held {
  const value: Held = { session, agents: {} }
  for (const [id, events] of held) setOwn(value.agents, id, [...events])
  if (heldLaunches.length > 0) value.launches = heldLaunches.map(one => ({ ...one }))
  if (passed.size > 0) value.passed = [...passed]
  return value
}

// this copy's held events, spawns' answers and ids passed become `value`'s.
function setHeld(value: Held) {
  held.clear()
  for (const [id, events] of Object.entries(value.agents)) held.set(id, [...events])
  heldLaunches = (value.launches ?? []).map(one => ({ ...one }))
  passed.clear()
  for (const id of value.passed ?? []) notePassed(id)
}

// a replaced copy hands events over: it adds them to the held events in
// $.state, on the version it reads, read again and tried again when refused.
function handOver($: EngineInterface, items: readonly Handed[]): Promise<void> {
  stateQueue = stateQueue.then(() => handOverNow($, items)).catch(() => undefined)
  return stateQueue
}

async function handOverNow($: EngineInterface, items: readonly Handed[]) {
  for (let tries = 0; tries < HAND_TRIES; tries++) {
    const read = await $.state.get(HELD)
    const value = parseHeld(read.value, null) ?? emptyHeld(core?.session ?? '')
    for (const item of items) addTo(value, item)
    if (isLanded(await $.state.set(HELD, value, { ifVersion: read.version }))) return
  }
}

function addTo(value: Held, item: Handed) {
  if ('launch' in item) {
    value.launches = [...(value.launches ?? []), { ...item.launch }]
    return
  }
  const { agentId, event } = item
  setOwn(value.agents, agentId, byTime(ownOf(value.agents, agentId) ?? [], event))
  if (event.kind === 'step' && event.index === 0) value.passed = [...(value.passed ?? []).filter(id => id !== agentId), agentId].slice(-PASSED_KEPT)
}

// a record's own value under a key that may be any string (__proto__ too).
const ownOf = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined

function setOwn<T>(record: Record<string, T>, key: string, value: T) {
  Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true })
}

const isLanded = (result: unknown): boolean =>
  typeof result !== 'object' || result === null || (result as { isSet?: unknown }).isSet !== false

const versionAfter = (result: unknown, before: number): number => {
  const version = typeof result === 'object' && result !== null ? (result as { version?: unknown }).version : undefined
  return typeof version === 'number' && Number.isFinite(version) ? version : before + 1
}

// the calibration, when it changed: written with the earlier of the stored
// ping time and the session's, so the stored one never moves later; the
// samples are the session's own. Counts and marks merge by type, with expired
// stored marks omitted so a tick's forgetting is not undone. When the stored one cannot be read, nothing
// is written: the next save tries again.
async function importUnshared($: EngineInterface, now: number) {
  const stored = await $.store.get(CALIBRATION_KEY).catch(() => undefined)
  if (core !== null && !isReplaced && isCalibration(stored) && (core.calibration.unshared !== undefined || stored.unshared !== undefined)) {
    core.calibration.unshared = mergeUnshared(core.calibration.unshared, stored.unshared, { now, config: CONFIG })
  }
}

async function writeCalibration($: EngineInterface) {
  const state = core
  if (state === null || isReplaced) return
  const own = state.calibration
  const text = JSON.stringify(own)
  let stored: unknown
  try {
    stored = await $.store.get(CALIBRATION_KEY)
  } catch {
    return
  }
  const value = { ...own }
  if (isCalibration(stored)) {
    value.pingAfterMs = Math.min(own.pingAfterMs, stored.pingAfterMs)
    if (own.unshared !== undefined || stored.unshared !== undefined) value.unshared = mergeUnshared(own.unshared, stored.unshared, { now: await $.clock.now(), config: CONFIG })
  }
  if (isReplaced) return
  if (text === savedCalibration && isCalibration(stored) && stored.pingAfterMs === value.pingAfterMs && JSON.stringify(stored.unshared) === JSON.stringify(value.unshared)) return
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

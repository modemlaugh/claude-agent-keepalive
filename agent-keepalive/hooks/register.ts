// agent-keepalive: keeps a waiting helper agent's five-minute prompt cache
// warm. docs/design.md is the specification. the core (./core) decides; this
// module makes every engine call: it reads the agent list on a timer, asks the
// core what to do, makes each ping's model call and tells the core what became
// of it, writes the log, and keeps the core's state in $.state so that a reload
// resumes it.
//
// the engine's source scan refuses a module that passes `$` to a function
// made inside `register`: every function that takes `$` is declared at the
// top of this module.
import type {
  AgentInfo,
  CommandRunInput,
  CommandRunResult,
  EngineInterface,
  Hook,
  MatchedHook,
  Register,
  StateSetResult,
  Timer,
  TurnUsage,
} from 'claude-code'
import {
  DEFAULT_CONFIG,
  MIN_VERSION,
  PING_PROMPT,
  discardUnsent,
  endWaits,
  forgetEnds,
  forgetSums,
  helperEnded,
  initialState,
  isSupported,
  mergeUnshared,
  pingRefused,
  pingSettled,
  readResult,
  sumsOf,
  tick,
  warmCount,
} from './core'
import type { AgentView, Calibration, CoreState, HelperState, PingState, Launch, LogRecord, PendingTool, PingResult, Sums, Baseline, WaitState } from './core'
import { LOG_LINES, SAVED_TEXTS, savedFormOf } from './core/saved'
import { SWITCH_TEXTS, switchFormOf, switchText } from './core/session-switch'
import { commandTyped, promptSubmitted, sessionOver, toolFailed, toolRun } from './optimize'
import { attempt, dataFolder, remind, reminderAnswer, timeNow } from './reminder'
import { savedReport } from './saved'

// -- names and limits --

const CONFIG = DEFAULT_CONFIG
// the core's whole state, in the session's state.
const CORE = { plugin: 'agent-keepalive', key: 'core' } as const
// the calibration, in the plugin's store, across sessions. 0.1.x kept its own
// under `calibration`: what its forks showed does not count here.
const CALIBRATION_KEY = 'calibration-from'
// log files older than this are removed at a session's start, where the
// engine offers $.fs.remove.
const LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
// how many times a new copy tries to take the session's state at its start,
// when another write beats it each time.
const CLAIM_TRIES = 3
// the toasts: fixed text, nobody's message.
const WRITE_FAILED = 'agent-keepalive could not write its log; it keeps working'
const TOO_OLD = `agent-keepalive needs Claude Code ${MIN_VERSION} or later; it does nothing in this session`

// -- the module's state. a reload starts it over; $.state and $.store stay --

// true once this copy has read a version that is new enough. it is not read
// again: the version of a running process does not change.
let isVersionRead = false
let isVersionToastShown = false
// the core's state; null until the session starts, and for good on a version
// that is too old.
let core: CoreState | null = null
// the session's start, while it runs: what a ping's call answers meanwhile waits
// for it, since the start puts the state it reads in place of `core`.
let starting: Promise<void> = Promise.resolve()
// each session start counts one: a tick from before it changes nothing more.
let epoch = 0
let tickTimer: Timer | null = null
let isTicking = false
// each ping id's latest launch, until its call settles: a clock that went back can give
// an id again while an earlier call with it still runs.
const latestLaunch = new Map<string, Launch>()
// the agent rows of the latest tick, for the status line.
let lastAgents: AgentView[] = []
// the count of warm helpers in the status line's last drawing, or in the one asked for since.
let drawnCount = 0
// each agent's tool calls in progress, oldest first: names and numbers only.
const toolsInProgress = new Map<string, PendingTool[]>()
// where the log goes; null when the engine gives no plugin data folder.
let logFolder: string | null = null
let logPath: string | null = null
// the writes of the log, and of the state, one at a time.
let logQueue: Promise<void> = Promise.resolve()
// the records of each commit whose state is still being saved.
const unwritten = new Set<readonly LogRecord[]>()
let stateQueue: Promise<void> = Promise.resolve()
// what $.state and $.store last took, as JSON: the store is repaired when its value differs.
let savedState: string | null = null
let savedCalibration: string | null = null
// the version of the state in $.state that this copy last read or wrote: it
// writes only on that.
let coreVersion = 0
// true once a write of this copy's was refused and a core state stood: a newer
// copy took the session's state. this one writes no log line, no core state and
// no calibration, makes no ping and does not tick.
let isReplaced = false
// true from a session end that goes on under a new id (/clear, resume) until
// the wiring takes the new id.
let isSessionChanging = false
// true until this copy's first tick that reaches the core.
let firstTick = true
let isWriteToastShown = false
// each `off` counts one: an `on` whose write it came during does not turn the pings on.
let offsTyped = 0

// -- the session's start --

const sessionStarted: Hook<'session.start'> = async ($, e, next) => {
  // on a failure the plugin sits this session out rather than hold up its start.
  starting = starting.then(() => startSession($)).catch(() => undefined)
  await starting
  // not waited for: the session does not start later for it. in `claude -p` nobody would see it.
  if (isVersionRead && !isReplaced && e.isInteractive === true) void remind($)
  return next(e)
}

async function startSession($: EngineInterface) {
  if (!(await isVersionSupported($))) return
  notWaitedFor(tickTimer?.cancel())
  tickTimer = null
  epoch++
  // a start that comes again in this copy: its own writes land before the state
  // is read, so that they are resumed, and none of them is taken for another
  // copy's.
  await stateQueue
  const session: unknown = await $.session.id()
  // no state under such an id can be resumed: a reload would forget each give-up.
  if (typeof session !== 'string' || session === '') return
  const data = await dataFolder($)
  logFolder = data === undefined ? null : `${data}/logs`
  logPath = logFolder === null ? null : `${logFolder}/${session}.jsonl`
  let didReadCalibration = true
  const stored = await attempt(() => $.store.get(CALIBRATION_KEY)).catch(() => { didReadCalibration = false; return undefined })
  const calibration = isCalibration(stored) ? { ...stored } : undefined
  if (calibration?.unshared !== undefined) calibration.unshared = mergeUnshared(undefined, calibration.unshared, { now: await timeToMerge($), config: CONFIG })
  savedCalibration = calibration === undefined ? null : JSON.stringify(calibration)
  // this copy did not write the state that it takes over: a run can have ended unheard since then.
  const isNewHere = core === null || isReplaced
  isReplaced = false
  isSessionChanging = false
  await claimState($, session, calibration, isNewHere)
  // another copy holds the session's state: this one sits the session out.
  if (core === null || isReplaced) return
  if (didReadCalibration && (core.calibration.unshared !== undefined || calibration?.unshared !== undefined)) {
    core.calibration.unshared = mergeUnshared(core.calibration.unshared, calibration?.unshared, { now: await timeToMerge($), config: CONFIG })
  }
  tickTimer = $.clock.every(CONFIG.tickMs, () => void onTick($))
  notWaitedFor(tickTimer)
  await commit($, [])
  if (logFolder !== null) void removeOldLogs($, logFolder)
}

// the time for a merge at the start. with none the start goes on: a merge before
// all time takes no observation for old, and still leaves out a damaged one. the
// first tick takes out the old ones.
const timeToMerge = ($: EngineInterface): Promise<number> => timeNow($).catch(() => -Infinity)

// what a call that nothing waits for answered. it answers nothing today; a
// promise in its place could reject, with nobody there to handle it.
const notWaitedFor = (answer: unknown): void => void Promise.resolve(answer).catch(() => undefined)

// the first engine call of a session. on a version that is too old, or that
// cannot be read, the plugin does nothing more than say so, once.
async function isVersionSupported($: EngineInterface): Promise<boolean> {
  if (isVersionRead) return true
  // an older version can have no $.session.version: that call throws too.
  const answer: unknown = await readVersion($).catch(() => undefined)
  isVersionRead = isSupported((answer as { version?: unknown } | null | undefined)?.version)
  if (isVersionRead || isVersionToastShown) return isVersionRead
  isVersionToastShown = true
  notWaitedFor($.ui.toast(TOO_OLD))
  return false
}

const readVersion = async ($: EngineInterface): Promise<unknown> => $.session.version()

// reads the session's state, resumes it when it is this session's, and writes
// it at once on the version read: from then on, a write of an older copy of
// the plugin, on the version it last saw, is refused.
async function claimState($: EngineInterface, session: string, calibration: Calibration | undefined, isNewHere: boolean) {
  for (let tries = 0; tries < CLAIM_TRIES; tries++) {
    const read = await $.state.get(CORE)
    // with no version the state cannot be held: the same as a failed read.
    if (typeof read.version !== 'number') throw new Error('the state has no version')
    // a state of another session or of 0.1.x is not resumed: the session starts
    // afresh, with the stored calibration.
    const value = read.value
    const resumed = isResumable(value, session) ? value : null
    const state = resumed === null ? initialState(session, calibration, CONFIG) : isNewHere ? forgetEnds(resumed) : resumed
    core = state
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

// what a resumed state must hold: a check for each field of the type contract.
// the core trusts its state, so one malformed entry would stop every tick. a
// field added to one of the types below fails the type check until it has its
// check here.
type Check = (value: unknown) => boolean
type Fields<T> = { [K in keyof T]-?: Check }

const isString: Check = value => typeof value === 'string'
const isNumber: Check = value => typeof value === 'number' && Number.isFinite(value)
const isBoolean: Check = value => typeof value === 'boolean'
const optional = (check: Check): Check => value => value === undefined || check(value)
const isTtl: Check = value => value === '5m' || value === '1h'
// says nothing of the prototype: the engine's objects can come from outside this module's realm.
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const hasFields = (value: unknown, fields: Record<string, Check>): boolean =>
  isObject(value) && Object.entries(fields).every(([key, check]) => check(value[key]))
// each entry under its own id: the core finds an entry by its key, and takes it out by its id.
const entriesOf = (fields: Record<string, Check>): Check => value =>
  isObject(value) && Object.entries(value).every(([key, entry]) => hasFields(entry, fields) && (entry as { id: string }).id === key)

const toolFields: Fields<PendingTool> = {
  name: isString, timeoutMs: optional(isNumber), background: optional(isBoolean),
}
const helperFields: Fields<HelperState> = {
  id: isString, type: optional(isString), project: optional(isString),
  gen: isNumber, base: isNumber, model: optional(isString), ttl: optional(isTtl),
  spent: isNumber, prefix: optional(isNumber), pings: isNumber,
  mark: optional(value => value === 'cold' || value === 'exhausted' || value === 'suspended'),
  warm: isBoolean,
  logged: value => Array.isArray(value) && value.every(isString),
  first: optional(value => value === true),
}
const pingFields: Fields<PingState> = {
  id: isString, project: optional(isString), type: optional(isString),
  helperProject: optional(isString), helperId: isString, gen: isNumber,
  base: isNumber, launchAt: isNumber, latenessMs: isNumber,
  pendingTool: optional(value => hasFields(value, toolFields)),
  model: optional(isString), ttl: optional(isTtl),
}
const isFlag: Check = optional(value => value === true)
const sumFields: Fields<Sums> = { read: isNumber, write: isNumber, input: isNumber, hasOthers: isFlag }
const baselineFields: Fields<Baseline> = { ...sumFields, tokens: isNumber }
const waitFields: Fields<WaitState> = {
  id: isString, helper: isString, gen: isNumber, model: optional(isString), ttl: optional(isTtl),
  first: isFlag, ran: isNumber, spent: isNumber,
  prefix: optional(isNumber), pingRead: optional(isNumber), isPart: isFlag,
  base: optional(value => hasFields(value, baselineFields)), seenAt: isNumber,
  after: optional(value => hasFields(value, sumFields)), nextAt: optional(isNumber),
  isUnsure: isFlag, over: isFlag, done: isFlag, isLast: isFlag, gone: isFlag,
}
// the core reads a malformed `firstSeen`, `unsharedMarked` or
// `calibration.unshared` safely: none of them costs the session its state.
const coreFields: Fields<CoreState> = {
  v: value => value === 2, session: isString,
  helpers: entriesOf(helperFields), pings: entriesOf(pingFields),
  calibration: isCalibration, backoffUntil: isNumber, backoffMs: isNumber,
  lastTickAt: optional(isNumber), project: optional(isString), pingsOff: optional(isBoolean),
  firstSeen: () => true, unsharedMarked: () => true,
  waits: optional(entriesOf(waitFields)), since: optional(value => value === null || isNumber(value)),
  ended: optional(value => isObject(value) && Object.values(value).every(isNumber)),
}

function isResumable(value: unknown, session: string): value is CoreState {
  return hasFields(value, coreFields) && (value as CoreState).session === session
}

// the log files older than 30 days, where the engine offers $.fs.remove. where
// it has none, the first call throws, and the cleanup ends.
type RemovingFs = { remove: (path: string) => Promise<void> }

async function removeOldLogs($: EngineInterface, folder: string) {
  try {
    const now = await timeNow($)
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
  // each end takes back the OK to read the session logs.
  sessionOver()
  const isGoingOn = e.reason === 'clear' || e.reason === 'resume'
  // beside the rest of the end, which shares one short bound with it.
  const lines = isGoingOn ? undefined : lastLines($)
  const result = await next(e)
  await lines
  if (isGoingOn) {
    isSessionChanging = true
    try {
      await followSession($)
    } catch {
      // the id is read again at the next tick.
    }
  }
  return result
}

// the session ends for good: the waits that are still on get their lines now, and
// so do those that closed just before, whose state is still being saved. an exit
// stays fast: nothing is waited for but the lines, and with none there is no call
// at all. the state is saved for a session that goes on all the same.
async function lastLines($: EngineInterface) {
  if (core === null || isReplaced) return
  if (Object.values(core.waits ?? {}).some(one => one.ran > 0)) {
    try {
      const at = await timeNow($)
      await starting
      if (core === null || isReplaced) return
      const out = endWaits(core, at)
      core = out.state
      void commit($, out.logs)
    } catch {
      // the clock did not answer: these waits stay without a line, as after a crash.
    }
  }
  const lines = [...unwritten].flat()
  unwritten.clear()
  void writeLog($, lines)
  await logQueue
}

// compares $.session.id() with the state's session. on a difference: the
// state takes the new id, the log moves to its file, and the state is saved.
// the host may have reset the state at the change: a refused write is read
// again, and saved again on the version that stands when no core state stands
// (saveNow).
async function followSession($: EngineInterface) {
  await starting
  if (core === null || isReplaced) return
  const mine = epoch
  const id = await $.session.id()
  // a session start that came meanwhile takes the new id itself.
  if (mine !== epoch) return
  if (core === null || isReplaced || typeof id !== 'string' || id === '' || id === core.session) return
  adoptSession(id)
  await save($)
}

function adoptSession(id: string) {
  if (core === null) return
  isSessionChanging = false
  // the list's sums start over with the session, so those read before say nothing
  core = { ...forgetSums(core), session: id, unsharedMarked: [], pingsOff: undefined }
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
  const mine = epoch
  try {
    await followSession($)
  } catch {
    // the id is read again at the next tick.
  }
  const now = await timeNow($)
  const list = await $.agent.list()
  // a read that fails, and a root that is no text, give no project.
  const root: unknown = await attempt(() => $.session.root()).catch(() => undefined)
  const project = typeof root === 'string' ? root : undefined
  await importUnshared($, now)
  if (core === null || isReplaced || mine !== epoch) return
  const agents = list.map(viewOf)
  lastAgents = agents
  const out = tick(core, { now, agents, config: CONFIG, project, ...(firstTick ? { firstTick: true } : {}) })
  firstTick = false
  core = out.state
  askForDrawing($, now)
  for (const launch of out.launches) latestLaunch.set(launch.id, launch)
  // the state first: a reload from here on finds the pings in flight, and
  // closes them. no write landed, no call: another copy can hold the state.
  if (!(await commit($, out.logs))) {
    for (const launch of out.launches) forgetLaunch(launch)
    return
  }
  // no call holds up the next tick.
  for (const launch of out.launches) void sendPing($, launch)
}

// a field of a kind that the state cannot hold counts as absent: with it in the
// state, a new start could not resume the state, and would forget each give-up.
function viewOf(info: AgentInfo): AgentView {
  const view: AgentView = {
    id: info.id,
    type: isString(info.type) ? info.type : undefined,
    status: info.status,
    kind: info.kind,
  }
  if (isString(info.model)) view.model = info.model
  const request = info.lastRequest
  if (isObject(request)) {
    view.lastRequest = { at: request.at, model: isString(request.model) ? request.model : '' }
    if (isTtl(request.cacheTtl)) view.lastRequest.cacheTtl = request.cacheTtl
  }
  const tool = toolsInProgress.get(info.id)?.at(-1)
  if (tool !== undefined) view.pendingTool = { ...tool }
  if (Number.isFinite(info.startTime)) view.startTime = info.startTime
  const sums = sumsOf(info.usage, info.lastRequest?.model)
  if (sums !== undefined) view.sums = sums
  // 0 before its first reading.
  if (isNumber(info.tokenCount) && info.tokenCount > 0) view.tokenCount = info.tokenCount
  return view
}

// -- a ping --

// an earlier launch never takes out a later one with the same id.
function forgetLaunch(launch: Launch) {
  if (latestLaunch.get(launch.id) === launch) latestLaunch.delete(launch.id)
}

// a ping, from its launch until the core has what became of it. its start is the
// clock just before the call. when the clock does not answer, the core learns
// nothing, and the ping fails at its deadline. a launch that finds the switch
// off at that point makes no call.
async function sendPing($: EngineInterface, launch: Launch) {
  try {
    const requestAt = await timeNow($)
    if (isReplaced) return
    // the last look at the switch: no wait may come between it and the call.
    if (core?.pingsOff === true) return await withdraw($, launch)
    const result = await callModel($, launch.helperId)
    const at = await timeNow($)
    // a /clear since the last tick: the line goes to the new id's log.
    if (isSessionChanging) await followSession($).catch(() => undefined)
    await starting
    if (core === null || isReplaced || latestLaunch.get(launch.id) !== launch) return
    const { id } = launch
    const out =
      result === null
        ? pingRefused(core, { id, at, config: CONFIG })
        : pingSettled(core, { id, result, requestAt, at, config: CONFIG })
    core = out.state
    askForDrawing($, at)
    await commit($, out.logs)
  } catch {
    // this copy can no longer reach the engine, or the clock did not answer.
  } finally {
    forgetLaunch(launch)
  }
}

// a ping that `off` kept from its call: nothing was sent, so its slot is free.
async function withdraw($: EngineInterface, launch: Launch) {
  await starting
  if (core === null || isReplaced || latestLaunch.get(launch.id) !== launch) return
  core = discardUnsent(core, launch.id)
  await commit($, [])
}

// one request that reads the helper's cached prefix: the same for every agent
// type. null when Claude Code refused it: only a throw of this call says so.
async function callModel($: EngineInterface, helperId: string): Promise<PingResult | null> {
  let answer: unknown
  try {
    answer = await $.model.complete({ from: { agentId: helperId }, prompt: PING_PROMPT, maxTokens: 1, timeoutMs: CONFIG.deadlineMs })
  } catch {
    return null
  }
  // the counts and the model: the reply's text goes no further.
  return readResult(answer)
}

// -- the tool calls --

// only watches, for the log's `pending` fields: each call and its result pass
// on unchanged.
const toolCalled: Hook<'tool.call'> = async (_$, e, next) => {
  const agentId = e.agentId
  if (agentId === undefined) return next(e)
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

// -- the end of a helper --

// the list never takes in a helper's last request, so the counts of the run are
// read here. of the event: the agent's id and the counts, nothing else. the
// plugin's work is not waited for.
const turnCompleted: Hook<'turn.complete'> = async ($, e, next) => {
  const agentId: unknown = e.agentId
  if (agentId === undefined) return next(e)
  if (typeof agentId === 'string') void helperDone($, agentId, e.usage)
  else void endMissed($)
  return next(e)
}

async function helperDone($: EngineInterface, helperId: string, run: TurnUsage | undefined) {
  try {
    if (!isVersionRead || isReplaced) return
    // before anything else, since the helper's next run can begin: which request was this run's last
    const listAt = await lastRequestAt($, helperId)
    const at = await timeNow($)
    // a /clear since the last tick: the line goes to the new id's log.
    if (isSessionChanging) await followSession($).catch(() => undefined)
    // a session start can have begun during these waits: it puts the state it reads in place of `core`.
    await starting
    if (core === null || isReplaced) return
    const out = helperEnded(core, { helperId, sums: sumsOf([run], run?.model), model: run?.model, at, listAt, config: CONFIG })
    core = out.state
    await commit($, out.logs)
  } catch {
    // this copy can no longer reach the engine, or the clock did not answer.
    await endMissed($)
  }
}

// a run ended, and the core cannot be told of it. taken for one that goes on, it
// could make a lost cache pass for one that was kept.
async function endMissed($: EngineInterface) {
  await starting
  if (core === null || isReplaced) return
  // before the first tick too: this copy is no older than the end that it missed.
  core = { ...forgetEnds(core), since: null }
  await save($)
}

// the list can still name the helper at its end. one that cannot be read gives no time.
async function lastRequestAt($: EngineInterface, helperId: string): Promise<number | undefined> {
  const list: unknown = await attempt(() => $.agent.list()).catch(() => undefined)
  const rows: (Partial<AgentInfo> | null | undefined)[] = Array.isArray(list) ? list : []
  const at = rows.find(one => one?.id === helperId)?.lastRequest?.at
  return Number.isFinite(at) ? at : undefined
}

// -- the status line --

const statusDrawn: MatchedHook<'ui.render', { component: 'StatusLine' }> = async ($, e, next) => {
  if (core === null) return next(e)
  // with no time no helper is known to be warm.
  const now = await timeNow($).catch(() => undefined)
  if (now === undefined) return next(e)
  const n = warmCount(core, { now, agents: lastAgents, config: CONFIG })
  drawnCount = n
  if (n <= 0) return next(e)
  return next({ ...e, props: { ...e.props, text: `${e.props.text ?? ''} ♨️${n}` } })
}

// the engine keeps a drawing until its props change or a plugin asks for a new
// one: asked for when the count is not the one drawn, so that the mark comes
// and goes with no turn.
function askForDrawing($: EngineInterface, now: number) {
  if (core === null) return
  const n = warmCount(core, { now, agents: lastAgents, config: CONFIG })
  if (n === drawnCount) return
  drawnCount = n
  try {
    notWaitedFor($.ui.invalidate('ui.render'))
  } catch {
    // the mark waits for the next drawing.
  }
}

// -- the state and the log --

// after a change: the state to $.state, the calibration to $.store, then, while
// this copy holds the state, the core's records to the log. true when the state
// landed.
async function commit($: EngineInterface, logs: readonly LogRecord[]): Promise<boolean> {
  unwritten.add(logs)
  const hasLanded = await save($)
  // the session's end takes them out when it writes them first.
  const isUnwritten = unwritten.delete(logs)
  if (isReplaced) return false
  if (isUnwritten) await writeLog($, logs)
  return hasLanded
}

function save($: EngineInterface, turnOn?: number): Promise<boolean> {
  const saved = stateQueue.then(() => saveNow($, turnOn)).catch(() => false)
  stateQueue = saved.then(() => undefined)
  return saved
}

// writes the state as it is when its turn comes, so a write queued behind
// another takes the latest. for an `on` (`turnOn`: the count of `off` when it was
// typed) it writes it with the switch on, and only a write that landed turns it
// on here: until then no ping launches.
async function saveNow($: EngineInterface, turnOn: number | undefined): Promise<boolean> {
  let hasLanded = false
  for (let tries = 0; tries < 2 && core !== null && !isReplaced; tries++) {
    hasLanded = await writeState($, turnOn === undefined ? core : { ...core, pingsOff: undefined })
    if (hasLanded) {
      if (turnOn === offsTyped && core !== null) core = { ...core, pingsOff: undefined }
      break
    }
    // refused: what stands now tells who moved the version. a core state that
    // stands is another copy's, which holds the session's state from now on.
    const standing = await $.state.get(CORE)
    if (isStanding(standing.value)) {
      replaced()
      return false
    }
    // no core state stands: the host cleared the session's state (a /clear, a
    // resume). saved again on the version that stands, under the new id once
    // $.session.id() gives it. with no version there is nothing to write on: the
    // same as a failed read.
    if (typeof standing.version !== 'number') throw new Error('the state has no version')
    coreVersion = standing.version
    savedState = null
    try {
      const id = await $.session.id()
      if (core !== null && typeof id === 'string' && id !== '' && id !== core.session) adoptSession(id)
    } catch {
      // the id is read again at the next tick.
    }
  }
  // the state stands whatever becomes of the calibration: the next save tries again.
  await writeCalibration($).catch(() => undefined)
  return hasLanded
}

const isStanding = (value: unknown): boolean => value !== undefined && value !== null

// a newer copy holds the session's state: this one writes it no more, and
// ticks no more (a reload stops its timer in any case).
function replaced() {
  isReplaced = true
  notWaitedFor(tickTimer?.cancel())
  tickTimer = null
}

// the core's state, on the version this copy last read or wrote: the version
// tells whether this copy still holds the session's state. false when the write
// was refused.
async function writeState($: EngineInterface, state: CoreState): Promise<boolean> {
  const text = JSON.stringify(state)
  if (text === savedState) return true
  const result = await $.state.set(CORE, state, { ifVersion: coreVersion })
  if (!isLanded(result)) return false
  coreVersion = versionAfter(result, coreVersion)
  savedState = text
  return true
}

const isLanded = (result: unknown): boolean =>
  typeof result !== 'object' || result === null || (result as { isSet?: unknown }).isSet !== false

const versionAfter = (result: unknown, before: number): number => {
  const version = typeof result === 'object' && result !== null ? (result as { version?: unknown }).version : undefined
  return typeof version === 'number' && Number.isFinite(version) ? version : before + 1
}

// takes in what other sessions learned, at the tick. a failed read changes nothing.
async function importUnshared($: EngineInterface, now: number) {
  const stored = await attempt(() => $.store.get(CALIBRATION_KEY)).catch(() => undefined)
  if (core !== null && !isReplaced && isCalibration(stored) && (core.calibration.unshared !== undefined || stored.unshared !== undefined)) {
    core.calibration.unshared = mergeUnshared(core.calibration.unshared, stored.unshared, { now, config: CONFIG })
  }
}

// writes when this session's calibration changed since its last write, or when
// the stored ping time or observations differ from those it would write. the
// samples are the session's own, and the ping time never moves later. a failed
// read leaves it to the next save.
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
    if (own.unshared !== undefined || stored.unshared !== undefined) value.unshared = mergeUnshared(own.unshared, stored.unshared, { now: await timeNow($), config: CONFIG })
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
    notWaitedFor($.ui.toast(WRITE_FAILED))
  }
}

// -- the switch: ./core/session-switch has the words and the texts --

// `/agent-keepalive off` and `on`, answered with no model call. null when it is
// another command, or when a write showed that another copy holds the state.
async function switchAnswer($: EngineInterface, e: CommandRunInput): Promise<CommandRunResult | null> {
  const form = switchFormOf(e.command, e.args)
  if (form === null) return null
  const shown = (text: string): CommandRunResult => ({ text, isTextDisplayOnly: true })
  if (form === 'forms') return shown(SWITCH_TEXTS.FORMS)
  // the session id first: right after a /clear the state still has the former
  // one, and the next tick would drop the choice with it.
  await catchUp($)
  if (isReplaced) return null
  if (core === null) return shown(SWITCH_TEXTS.NOT_READY)
  const wasOff = core.pingsOff === true
  let isSaved = true
  if (form === 'off') {
    // off before the write: no call begins from here, also when the write fails.
    offsTyped++
    core = { ...core, pingsOff: true }
    // queued before any wait: a session start that comes from here on lets this write land, and reads the choice.
    const saved = save($)
    await redraw($)
    isSaved = await saved
  } else if (wasOff) {
    isSaved = await save($, offsTyped)
    await redraw($)
  }
  // the waits above can change the choice: a new session, a repeated session start, a later `off`.
  await catchUp($)
  return isReplaced ? null : shown(switchText(form, wasOff, isSaved, core?.pingsOff === true))
}

// takes a new session id, and waits for a session start that runs: one can begin while the id is read.
async function catchUp($: EngineInterface) {
  await followSession($).catch(() => undefined)
  await starting
}

// the mark goes or comes with the choice, not only at the next tick.
async function redraw($: EngineInterface) {
  const now = await timeNow($).catch(() => undefined)
  if (now !== undefined) askForDrawing($, now)
}

// -- what the pings saved: ./saved reads the logs, ./core/saved adds them up --

// `/agent-keepalive saved`, answered with no model call. null when it is another
// command.
async function savedAnswer($: EngineInterface, e: CommandRunInput): Promise<CommandRunResult | null> {
  const form = savedFormOf(e.command, e.args)
  if (form === null) return null
  const shown = (text: string): CommandRunResult => ({ text, isTextDisplayOnly: true })
  if (form === 'help') return shown(SAVED_TEXTS.HELP)
  // right after a /clear the log is still the former session's.
  await followSession($).catch(() => undefined)
  if (isReplaced) return null
  if (core === null) return shown(SWITCH_TEXTS.NOT_READY)
  // the lines still to be written count too.
  await logQueue
  return shown(await savedReport($, logFolder, logPath))
}

// -- the optimize command: ./optimize serves it --

// a copy that does nothing, or that another copy replaced, only passes the command on.
const commandRun: Hook<'command.run'> = async ($, e, next) => {
  const isWorking = isVersionRead && !isReplaced
  const switched = isWorking ? await switchAnswer($, e) : null
  if (switched !== null) return switched
  const saved = isWorking ? await savedAnswer($, e) : null
  if (saved !== null) return saved
  const answer = isWorking ? await reminderAnswer($, e) : null
  if (answer !== null) return answer
  await commandTyped($, e, isWorking)
  return next(e)
}

// -- the hooks --

export const register: Register = on => {
  on('session.start', sessionStarted)
  on('session.end', sessionEnded)
  on('tool.call', toolCalled)
  on('turn.complete', turnCompleted)
  on('ui.render', { component: 'StatusLine' }, statusDrawn)
  on('command.run', commandRun)
  on('prompt.submit', promptSubmitted)
  on('tool.run', { tool: 'mcp__agent-keepalive__optimize' }, toolRun).catch(toolFailed)
}

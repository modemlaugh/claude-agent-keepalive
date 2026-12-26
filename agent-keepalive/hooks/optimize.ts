// the wiring of `/agent-keepalive optimize`: it registers the tool, serves it,
// keeps the OK to read the session logs, and makes every engine call of the
// command. the core (./core/optimize) has the rules and the texts.
// docs/design.md, "The optimize command", is the specification.
//
// the failure of an engine call is caught where the call is made, and its words
// go nowhere: they can hold a path or a text. every function that takes `$` is
// declared at the top of this module, as in ./register.
import type { CommandRunInput, EngineInterface, Hook, MatchedHook } from 'claude-code'
import {
  RANGE_BYTES,
  TEXTS,
  TOOL,
  daysOf,
  inForce,
  isOptimize,
  isPersonsPrompt,
  logReader,
  lookText,
  measureRuns,
  placesOf,
  reportText,
  runsOf,
  settingsText,
} from './core/optimize'
import type { CacheValues, InForce, Log, LogReader, Places, Source } from './core/optimize'
import { attempt, auditDone, dataFolder, timeNow } from './reminder'

const DAY_MS = 24 * 60 * 60 * 1000
const FOLDERS_AT_ONCE = 8
const FILES_AT_ONCE = 4
/** claude code sees a change of a settings file about a second later, and Claude asks right after a change */
const SETTLE_MS = 2000
/** the length of a full range in base64 */
const FULL_RANGE = 4 * Math.ceil(RANGE_BYTES / 3)

// -- the OK --

/** a log by its whole path, with the size that the look saw */
type LogFile = { path: string; size: number }
type Look = {
  days: number
  since: number
  until: number
  /** the folder that holds the logs, at any depth */
  root: string
  files: LogFile[]
  /** the folders that could not be listed */
  unlisted: number
  /** the person's prompts since this look that stand: with one, the logs may be read */
  answers: number
}

// what this copy saw since the round began. each command with `optimize` and
// each session end puts a new one in its place, so a call that still runs knows
// by it that its round is over. never in $.state: a reload starts over.
type Round = { readonly isTyped: boolean; look: Look | null }
let round: Round = { isTyped: false, look: null }

export async function commandTyped($: EngineInterface, e: CommandRunInput, isWorking: boolean): Promise<void> {
  if (!isWorking || !isOptimize(e.command, e.args)) return
  round = { isTyped: true, look: null }
  try {
    await $.tool.register(TOOL)
  } catch {
    // the command goes on: the skill says what to do with no tool.
  }
}

export function sessionOver(): void {
  round = { isTyped: false, look: null }
}

// a person's prompt counts from the moment it comes, since its turn can start
// before `next` answers. one that does not enter is taken back.
export const promptSubmitted: Hook<'prompt.submit'> = async (_$, e, next) => {
  const look = isPersonsPrompt(e) ? round.look : null
  if (look === null) return next(e)
  look.answers += 1
  let hasEntered = false
  try {
    const result = await next(e)
    hasEntered = result.drop === undefined
    return result
  } finally {
    if (!hasEntered) look.answers -= 1
  }
}

// -- the tool --

export const toolRun: MatchedHook<'tool.run', { tool: 'mcp__agent-keepalive__optimize' }> = async ($, e, next) => {
  try {
    return { result: await answerTo($, e, next.signal) }
  } catch {
    return toolFailed()
  }
}

export const toolFailed = () => ({ result: TEXTS.FAILED })

type ToolInput = { agentId?: unknown; action?: unknown; days?: unknown }

async function answerTo($: EngineInterface, e: ToolInput, signal: AbortSignal): Promise<string> {
  if (e.agentId !== undefined) return TEXTS.SUBAGENT
  if (e.action === 'settings') {
    await attempt(() => $.clock.sleep(SETTLE_MS, { signal })).catch(() => undefined)
    return settingsText(await readForce($), await readPlaces($))
  }
  const mine = round
  const isStopped = () => signal.aborted || mine !== round
  if (e.action === 'look') {
    const days = daysOf(e.days)
    return days === null ? TEXTS.BAD_DAYS : lookAt($, days, mine, isStopped)
  }
  if (e.action !== 'analyze') return TEXTS.BAD_ACTION
  if (!mine.isTyped) return TEXTS.NO_COMMAND
  if (mine.look === null) return TEXTS.NO_LOOK
  if (mine.look.answers === 0) return TEXTS.NO_ANSWER
  return analyze($, mine.look, isStopped)
}

/** counts the logs. it opens none */
async function lookAt($: EngineInterface, days: number, mine: Round, isStopped: () => boolean): Promise<string> {
  const until = await timeNow($).catch(() => null)
  if (until === null) return TEXTS.FAILED
  const places = await readPlaces($)
  const { config } = places
  if (config === undefined) return TEXTS.NO_FOLDER
  const since = until - days * DAY_MS
  const root = `${config}/projects`
  const { files, unlisted } = await listLogs($, root, since, isStopped)
  if (isStopped()) return TEXTS.STOPPED
  // with no command there is no OK to ask for, so the look does not count.
  if (mine.isTyped) mine.look = { days, since, until, root, files, unlisted, answers: 0 }
  // with no log there is nothing more to do: without the date the reminder would come each day.
  if (mine.isTyped && files.length === 0) await auditDone($)
  const bytes = files.reduce((sum, file) => sum + file.size, 0)
  return lookText({ days, logs: files.length, bytes, unlisted, isTyped: mine.isTyped, places: { ...places, config } })
}

async function analyze($: EngineInterface, look: Look, isStopped: () => boolean): Promise<string> {
  const places = await readPlaces($)
  if (places.config === undefined) return TEXTS.NO_FOLDER
  const force = await readForce($)
  const { logs, unread } = await readLogs($, look, isStopped)
  if (isStopped()) return TEXTS.STOPPED
  // the engine's limit on a hook's own time stands still while a call is in flight, so the counting is done behind one:
  // the runs and the file's text behind this one, and the report's rows behind the first write.
  // the numbers of each run go to the data folder, beside the folder of its logs, which is cleaned by age.
  const folderComing = dataFolder($)
  const { runs, neverWrote } = runsOf(logs)
  const measured = measureRuns(runs, places)
  const { days, since, until, files, unlisted } = look
  const rows = logs.reduce((sum, log) => sum + log.broken, 0)
  const parts = measured.numbers({ until, days })
  const folder = await folderComing
  if (isStopped()) return TEXTS.STOPPED
  const writing = folder === undefined ? undefined : writeNumbers($, folder, parts, isStopped)
  const analysis = measured.analysis()
  const written = await writing
  const report = reportText({
    days,
    since,
    until,
    logs: files.length - unread,
    unread: { logs: unread, folders: unlisted, rows },
    neverWrote,
    analysis,
    files: written,
    force,
    places,
  })
  // the last look at a stop: from here on the date and the report go together.
  if (isStopped()) return TEXTS.STOPPED
  await auditDone($)
  return report
}

/** the paths of the parts, once each is written: without one of them the report still stands, and says so */
async function writeNumbers(
  $: EngineInterface,
  folder: string,
  parts: readonly string[],
  isStopped: () => boolean,
): Promise<string[] | undefined> {
  const paths = parts.map((_, i) => `${folder}/audit${i === 0 ? '' : `-${i + 1}`}.jsonl`)
  for (const [i, path] of paths.entries()) {
    if (isStopped()) return undefined
    try {
      await $.fs.write(path, parts[i]!)
    } catch {
      return undefined
    }
  }
  await emptyParts($, folder, parts.length, isStopped)
  return paths
}

/** empties the parts of an earlier audit that had more of them than this one: the engine has no call that removes a file */
async function emptyParts($: EngineInterface, folder: string, last: number, isStopped: () => boolean): Promise<void> {
  if (isStopped()) return
  const entries = await $.fs.list(folder).catch(() => [])
  for (const { name, kind, size } of entries) {
    const part = /^audit-([1-9][0-9]*)\.jsonl$/.exec(name)
    if (kind !== 'file' || size === 0 || part === null || Number(part[1]) <= last) continue
    if (isStopped()) return
    await $.fs.write(`${folder}/${name}`, '').catch(() => undefined)
  }
}

// -- the files --

/** the logs at any depth that were modified in the window. a link is `other`, so none is followed */
async function listLogs($: EngineInterface, root: string, since: number, isStopped: () => boolean) {
  const files: LogFile[] = []
  let unlisted = 0
  const folders = [root]
  while (folders.length > 0 && !isStopped()) {
    const some = folders.splice(0, FOLDERS_AT_ONCE)
    const lists = await Promise.all(some.map((folder) => $.fs.list(folder).catch(() => null)))
    lists.forEach((entries, i) => {
      if (entries === null) unlisted += 1
      for (const { name, kind, size, mtimeMs } of entries ?? []) {
        const path = `${some[i]}/${name}`
        if (kind === 'dir') folders.push(path)
        else if (kind === 'file' && name.endsWith('.jsonl') && mtimeMs >= since) files.push({ path, size })
      }
    })
  }
  return { files, unlisted }
}

/** what the reading gives: the logs that were read, and how many could not be */
type Found = { logs: Log[]; unread: number }

/** a file under way, and where its next range starts */
type Range = { file: LogFile; reader: LogReader; offset: number }

async function readLogs($: EngineInterface, look: Look, isStopped: () => boolean): Promise<Found> {
  const found: Found = { logs: [], unread: 0 }
  // an empty file has no range to ask for
  const files = look.files.filter((file) => file.size > 0).values()
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, () => readSome($, look, files, isStopped, found)))
  return found
}

/** reads one file after the other, as long as `files` has one. four of these share it */
async function readSome($: EngineInterface, look: Look, files: Iterator<LogFile>, isStopped: () => boolean, found: Found) {
  let range = isStopped() ? null : nextFile(look, files)
  let coming = range && readRange($, range)
  while (range !== null) {
    const base64 = await coming
    if (isStopped()) return
    const { file, reader, offset } = range
    // a range that is not full is the end of the file, whatever size the look saw
    const isLast = base64 === null || base64.length < FULL_RANGE || offset + RANGE_BYTES >= file.size
    const next = isLast ? nextFile(look, files) : { file, reader, offset: offset + RANGE_BYTES }
    // asked for before the bytes in hand are worked on: the engine's limit on
    // a hook's own time stands still while a call is under way.
    coming = next && readRange($, next)
    if (base64 === null) found.unread += 1
    else {
      reader.push(bytesOf(base64))
      if (isLast) found.logs.push(reader.end())
    }
    range = next
  }
}

function nextFile(look: Look, files: Iterator<LogFile>): Range | null {
  const { value: file, done } = files.next()
  if (done) return null
  // the core knows a log by its path below the root
  return { file, reader: logReader(file.path.slice(look.root.length + 1), look.since), offset: 0 }
}

/** bytes, since a range of text spoils a character that it cuts. null when it cannot be read */
async function readRange($: EngineInterface, { file, offset }: Range): Promise<string | null> {
  const length = Math.min(RANGE_BYTES, file.size - offset)
  try {
    return (await $.fs.read(file.path, { as: 'bytes', offset, length })).base64
  } catch {
    return null
  }
}

// the compiler's library does not have it yet
const bytesOf = (base64: string): Uint8Array =>
  (Uint8Array as unknown as { fromBase64: (text: string) => Uint8Array }).fromBase64(base64)

// -- the environment and the settings --

// the engine takes a variable's name only as it is spelled in the call.

async function readPlaces($: EngineInterface): Promise<Places> {
  // a read that fails counts as not set
  const unset = () => undefined
  return placesOf({
    CLAUDE_CONFIG_DIR: await attempt(() => $.env.get('CLAUDE_CONFIG_DIR')).catch(unset),
    HOME: await attempt(() => $.env.get('HOME')).catch(unset),
    USERPROFILE: await attempt(() => $.env.get('USERPROFILE')).catch(unset),
    TMPDIR: await attempt(() => $.env.get('TMPDIR')).catch(unset),
    TEMP: await attempt(() => $.env.get('TEMP')).catch(unset),
    TMP: await attempt(() => $.env.get('TMP')).catch(unset),
  })
}

async function readForce($: EngineInterface): Promise<InForce> {
  // null, so that the answer names what could not be read
  const failed = () => null
  return inForce({
    env: {
      FORCE_PROMPT_CACHING_5M: await attempt(() => $.env.get('FORCE_PROMPT_CACHING_5M')).catch(failed),
      CLAUDE_CODE_PROMPT_CACHE_TTL: await attempt(() => $.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL')).catch(failed),
      CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: await attempt(() => $.env.get('CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL')).catch(failed),
      ENABLE_PROMPT_CACHING_1H: await attempt(() => $.env.get('ENABLE_PROMPT_CACHING_1H')).catch(failed),
      DISABLE_PROMPT_CACHING: await attempt(() => $.env.get('DISABLE_PROMPT_CACHING')).catch(failed),
    },
    settings: {
      policy: await readSource($, 'policy'),
      flag: await readSource($, 'flag'),
      local: await readSource($, 'local'),
      project: await readSource($, 'project'),
      user: await readSource($, 'user'),
    },
  })
}

/** the two keys of one source, and nothing else of it */
async function readSource($: EngineInterface, source: Source): Promise<CacheValues['settings'][Source]> {
  try {
    const { promptCacheTtl, subagentPromptCacheTtl } = await $.settings.read({ source })
    return { promptCacheTtl, subagentPromptCacheTtl }
  } catch {
    return null
  }
}

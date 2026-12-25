// the wiring of `/agent-keepalive metrics`: it reads the plugin's own log files
// and hands their text to the core (./core/metrics), which adds them up.
// docs/design.md, "What the pings saved", is the specification. it opens
// nothing outside the plugin's log folder, and makes no model call.
//
// the failure of an engine call ends in a text that says so. every function that
// takes `$` is declared at the top of this module, as in ./register.
import type { EngineInterface } from 'claude-code'
import { METRICS_TEXTS, METRICS_WINDOW_MS, metricsText } from './core/metrics'
import type { Logs } from './core/metrics'
import { attempt, timeNow } from './reminder'

/** the text of each file, and how many could not be read: one file over the engine's read limit is one of them */
async function textsOf($: EngineInterface, paths: readonly string[]): Promise<Logs> {
  const texts: string[] = []
  let unread = 0
  for (const path of paths) {
    const text: unknown = await attempt(() => $.fs.read(path)).catch(() => undefined)
    if (typeof text === 'string') texts.push(text)
    else unread++
  }
  return { texts, unread }
}

/** whether there is a file or a folder. an answer that says neither is a failed read */
async function isThere($: EngineInterface, path: string): Promise<boolean> {
  const answer: unknown = await $.fs.exists(path)
  if (typeof answer !== 'boolean') throw new Error('the engine does not say whether the path exists')
  return answer
}

/** the answer for the session whose log is at `path`, in the log folder `folder` */
export async function metricsReport($: EngineInterface, folder: string | null, path: string | null): Promise<string> {
  if (folder === null || path === null) return METRICS_TEXTS.NO_LOG
  try {
    const now = await timeNow($)
    // before the first line there is no folder
    const entries = (await isThere($, folder)) ? await $.fs.list(folder) : []
    // a file last written before the window holds no line of it
    const month = entries
      .filter(one => one.kind === 'file' && one.name.endsWith('.jsonl') && !(one.mtimeMs < now - METRICS_WINDOW_MS))
      .map(one => `${folder}/${one.name}`)
    const session = (await isThere($, path)) ? [path] : []
    return metricsText({ session: await textsOf($, session), month: await textsOf($, month), now })
  } catch {
    return METRICS_TEXTS.NOT_READ
  }
}

// the wiring of `/agent-keepalive saved`: it reads the plugin's own log files
// and hands their text to the core (./core/saved), which adds them up.
// docs/design.md, "What the pings saved", is the specification. it opens
// nothing outside the plugin's log folder, and makes no model call.
//
// the failure of an engine call ends in a text that says so. every function that
// takes `$` is declared at the top of this module, as in ./register.
import type { EngineInterface } from 'claude-code'
import { SAVED_TEXTS, SAVED_WINDOW_MS, savedText } from './core/saved'
import type { Logs } from './core/saved'

/** the text of each file, and how many could not be read: one file over the engine's read limit is one of them */
async function textsOf($: EngineInterface, paths: readonly string[]): Promise<Logs> {
  const texts: string[] = []
  let unread = 0
  for (const path of paths) {
    try {
      texts.push(await $.fs.read(path))
    } catch {
      unread++
    }
  }
  return { texts, unread }
}

/** the answer for the session whose log is at `path`, in the log folder `folder` */
export async function savedReport($: EngineInterface, folder: string | null, path: string | null): Promise<string> {
  if (folder === null || path === null) return SAVED_TEXTS.NO_LOG
  try {
    const now = await $.clock.now()
    // before the first line there is no folder
    const entries = (await $.fs.exists(folder)) ? await $.fs.list(folder) : []
    // a file last written before the window holds no line of it
    const month = entries
      .filter(one => one.kind === 'file' && one.name.endsWith('.jsonl') && !(one.mtimeMs < now - SAVED_WINDOW_MS))
      .map(one => `${folder}/${one.name}`)
    const session = (await $.fs.exists(path)) ? [path] : []
    return savedText({ session: await textsOf($, session), month: await textsOf($, month), now })
  } catch {
    return SAVED_TEXTS.NOT_READ
  }
}

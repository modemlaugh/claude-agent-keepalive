// shared by the tests/reminder-engine-*.test.ts files: a session with a value
// in the plugin's store, on top of optimize-harness.ts.
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { startAgain } from './engine-harness'
import type { Options, World } from './engine-harness'
import { NOW, command, optimize, seenOf } from './optimize-harness'
import type { Optimize } from './optimize-harness'

export { NOW }

export type Start = Options & {
  /** what the store holds under `reminder`; nothing when left out */
  reminder?: unknown
  /** the time by the plugin's clock */
  now?: number
}

/**
 * a session at `now`, with a person at the prompt unless `isInteractive` is
 * false. with a person, the session starts twice: once without one, which
 * reads no reminder, then with one.
 */
export async function start($: Engine, on: On, { reminder, now = NOW, isInteractive = true, ...options }: Start = {}): Promise<Optimize> {
  const store = { ...options.store, ...(reminder === undefined ? {} : { reminder }) }
  const o = await optimize($, on, { ...options, isInteractive: false, store })
  o.w.clockShift = now - o.w.clock.now()
  if (isInteractive) {
    await startAgain($, true)
    await o.w.clock.settle()
  }
  return o
}

/** the pop-ups and other toasts of the plugin, each with its options */
export const popups = (o: Optimize) => seenOf(o, 'ui.toast')

/** the reminder's value in the store */
export const stored = (w: World) => w.store.get('reminder')

/** `/agent-keepalive reminder` with these words after it */
export const type = ($: Engine, args = '', name?: string) => command($, `reminder ${args}`, name)

/** another session's write of the reminder's value, which moves its version */
export function beside(w: World, value: unknown) {
  w.store.set('reminder', value)
  w.storeVersions.set('reminder', (w.storeVersions.get('reminder') ?? 0) + 1)
}

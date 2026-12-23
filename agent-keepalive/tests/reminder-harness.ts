import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { optimize, NOW, command } from './optimize-harness'
import type { Options, World } from './engine-harness'
export { NOW }
export async function start($: Engine, on: On, options: Options & { reminder?: unknown; now?: number } = {}) {
 const o = await optimize($, on, { ...options, isInteractive: false, store: { ...options.store, reminder: options.reminder } })
 o.w.clockShift = (options.now ?? NOW) - o.w.clock.now()
 if (options.isInteractive !== false) {
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await o.w.clock.settle()
 }
 return o
}
export const stored = (w: World) => w.store.get('reminder')
export const popups = (w: World) => w.toasts
export const type = ($: Engine, args = '', name?: string) => command($, `reminder ${args}`, name)

export function beside(w: World, value: unknown) {
 w.store.set('reminder', value)
 w.storeVersions.set('reminder', (w.storeVersions.get('reminder') ?? 0) + 1)
}

// through the wiring, a list resumed with the core's state that no tick has
// merged yet (docs/design.md, Edge cases, "The wiring"): the status line reads
// it as a ping's result does, and leaves out what is malformed.
import { expect, test } from 'claude-code/testing'
import { session, row, at, statusLine, startAgain } from './engine-harness'

// the plugin's store, whose first read fails: the read at a session's start
class FailsFirstRead<K, V> extends Map<K, V> {
  failed = false
  override has(key: K): boolean {
    if (!this.failed) {
      this.failed = true
      throw new Error('store unavailable')
    }
    return super.has(key)
  }
}

test('a malformed calibration list read again by a session start, the store read failing, hides no warm helper before the next tick', async ($, on) => {
  const w = await session($, on, { agents: [row('h')] })
  await at(w, 270000)
  expect(await statusLine($, w, 'base')).toBe('base ☀️1')
  const held = w.state.get('agent-keepalive/core/')!
  const value = JSON.parse(JSON.stringify(held.value))
  value.calibration.unshared = 7
  w.state.set('agent-keepalive/core/', { value, version: held.version })
  const store = new FailsFirstRead<string, unknown>()
  for (const [k, v] of w.store) store.set(k, v)
  w.store = store
  await startAgain($)
  expect(store.failed).toBe(true)
  expect(await statusLine($, w, 'base')).toBe('base ☀️1')
})

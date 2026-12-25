// a new copy's claim of the session's state at its start: docs/design.md,
// "State and reloads" and "Edge cases", "The wiring". the state stands already,
// as after a reload.
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { initialState } from '../hooks/core'
import { PLUGIN, SECOND, SESSION, at, callsOf, row, session } from './engine-harness'
import type { Kept } from './engine-harness'

const KEY = `${PLUGIN}/core/`
const standing = (): Kept => ({
  state: new Map([[KEY, { value: initialState(SESSION), version: 3 }]]), files: new Map(), store: new Map(), agents: [], now: null,
})

/** the pings of a copy whose first `count` writes of the state each meet `trouble` */
async function claims($: Engine, on: On, count: number, trouble: (kept: Kept) => { deny: string } | undefined) {
  const kept = standing()
  let left = count
  on('*', (_$, e, next) => {
    if (next.event !== 'state.set' || left === 0) return next(e)
    left--
    return (trouble(kept) ?? next(e)) as never
  })
  const w = await session($, on, { kept, agents: [row('helper-a')] })
  await at(w, 275 * SECOND)
  expect(left).toBe(0)
  return callsOf(w, 'helper-a').length
}

test('the engine does not take the claim: the copy saves on the version it read, and pings', async ($, on) => {
  expect(await claims($, on, 1, () => ({ deny: 'the state takes no write in the test' }))).toBe(1)
})

test('another write beats the claim twice: the third lands, and the copy pings', async ($, on) => {
  const beaten = (kept: Kept) => {
    const held = kept.state.get(KEY)!
    kept.state.set(KEY, { value: held.value, version: held.version + 1 })
    return undefined
  }
  expect(await claims($, on, 2, beaten)).toBe(1)
})

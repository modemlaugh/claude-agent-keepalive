// a call that is stopped, as a person's interrupt does: docs/design.md, "The
// OK" ("An abort").
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { row } from './optimize-fixtures'
import { NOW, DAY, ROOT, TEXTS, analyze, command, gate, late, listed, log, look, opened, optimize, prompt, stopper } from './optimize-harness'
import type { Gate, Optimize } from './optimize-harness'

const WITH_STOPPER = { plugins: [stopper], timeoutMs: 20_000 }
const TITLE = '# Prompt cache lifetime: the last 30 days'

/** stops the call once the gate has its first caller, then opens the gate */
async function stopAt(o: Optimize, held: Gate, start: () => Promise<string>) {
  let stop = (_: boolean) => {}
  o.stop = new Promise((resolve) => (stop = resolve))
  const running = start()
  await held.reached
  await o.w.clock.settle()
  const before = held.count
  stop(true)
  await o.w.clock.settle()
  held.open()
  expect(await running).toBe('stopped from above')
  await o.w.clock.settle()
  expect(late(o)).toEqual([expect.objectContaining({ text: `late: ${TEXTS.STOPPED}` })])
  o.stop = Promise.resolve(false)
  // no call came to the gate after it was opened
  expect(held.count).toBe(before)
  return before
}

/** the command, a look and a person's prompt */
async function allowed($: Engine) {
  await command($)
  await look($)
  await prompt($)
}

describe('an abort stops an analyze', () => {
  test('between two files, and the OK still holds', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    for (let n = 0; n < 12; n++) log(o, `p/${n}.jsonl`, [row(`m${n}`, 0, { w: 9 })])
    await allowed($)
    const reading = gate()
    o.holdRead = reading.wait
    expect(await stopAt(o, reading, () => analyze($))).toBe(4)
    expect(opened(o)).toHaveLength(4)
    expect(await analyze($)).toContain(TITLE)
    expect(opened(o)).toHaveLength(16)
  })

  test('inside a file', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    o.files.set(`${ROOT}/p/s.jsonl`, { bytes: new Uint8Array(5 * 4_194_304), mtimeMs: NOW - DAY })
    await allowed($)
    const reading = gate()
    o.holdRead = reading.wait
    expect(await stopAt(o, reading, () => analyze($))).toBe(1)
    expect(opened(o)).toHaveLength(1)
  })
})

describe('an abort stops a look', () => {
  test('between two listings', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    for (let n = 0; n < 20; n++) log(o, `f${n}/s.jsonl`, [])
    await command($)
    const listing = gate()
    o.holdList = (input) => (input.path === ROOT ? undefined : listing.wait())
    expect(await stopAt(o, listing, () => look($))).toBe(8)
    expect(listed(o)).toHaveLength(9)
  })

  test('which then changes nothing', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/s.jsonl', [row('a', 0, { w: 9 })])
    await allowed($)
    const listing = gate()
    o.holdList = listing.wait
    await stopAt(o, listing, () => look($, 7))
    expect(await analyze($)).toContain(TITLE)
  })
})

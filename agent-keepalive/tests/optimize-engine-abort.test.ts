// a call that is stopped, as a person's interrupt does: docs/design.md, "The
// OK" ("An abort").
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { DATA } from './engine-harness'
import { bytesOf, row } from './optimize-fixtures'
import {
  DAY,
  FILE,
  NOW,
  ROOT,
  TEXTS,
  analyze,
  command,
  gate,
  interrupt,
  late,
  listed,
  log,
  look,
  opened,
  optimize,
  prompt,
  reminderWrites,
  seenOf,
  stopper,
  written,
} from './optimize-harness'
import type { Gate, Optimize } from './optimize-harness'

const WITH_STOPPER = { plugins: [stopper], timeoutMs: 20_000 }
const TITLE = '# Prompt cache lifetime: the last 30 days'
const EARLIER = 'the file of an earlier audit\n'

/** stops the call once the gate has its first caller, then opens the gate */
async function stopAt(o: Optimize, held: Gate, start: () => Promise<string>) {
  const { answer, count } = await interrupt(o, held, start)
  expect(answer).toBe('stopped from above')
  expect(late(o)).toEqual([expect.objectContaining({ text: `late: ${TEXTS.STOPPED}` })])
  // no call came to the gate after it was opened
  expect(held.count).toBe(count)
  return count
}

/** the command, a look and a person's prompt */
async function allowed($: Engine) {
  await command($)
  await look($)
  await prompt($)
}

describe('an abort stops an analyze', () => {
  test('between two files, with no file or date written, and the OK still holds', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    o.w.files.set(FILE, EARLIER)
    for (let n = 0; n < 12; n++) log(o, `p/${n}.jsonl`, [row(`m${n}`, 0, { w: 9 })])
    await allowed($)
    const reading = gate()
    o.holdRead = reading.wait
    expect(await stopAt(o, reading, () => analyze($))).toBe(4)
    expect(opened(o)).toHaveLength(4)
    expect(written(o)).toBe(EARLIER)
    expect(reminderWrites(o)).toEqual([])
    expect(await analyze($)).toContain(TITLE)
    expect(opened(o)).toHaveLength(16)
  })

  test('inside a file, with no file or date written', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    o.w.files.set(FILE, EARLIER)
    o.files.set(`${ROOT}/p/s.jsonl`, { bytes: new Uint8Array(5 * 4_194_304), mtimeMs: NOW - DAY })
    await allowed($)
    const reading = gate()
    o.holdRead = reading.wait
    expect(await stopAt(o, reading, () => analyze($))).toBe(1)
    expect(opened(o)).toHaveLength(1)
    expect(written(o)).toBe(EARLIER)
    expect(reminderWrites(o)).toEqual([])
  })

  test('before the first read, with no log opened', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/s.jsonl', [row('a', 0, { w: 9 })])
    await allowed($)
    const reading = gate()
    // only the first read of the settings waits
    o.holdSettings = () => {
      o.holdSettings = undefined
      return reading.wait()
    }
    await stopAt(o, reading, () => analyze($))
    expect(opened(o)).toEqual([])
  })

  test('while the file is written, with no listing of the data folder after it', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/s.jsonl', [row('a', 0, { w: 9 })])
    await allowed($)
    const writing = gate()
    o.holdWrite = writing.wait
    await stopAt(o, writing, () => analyze($))
    expect(listed(o)).not.toContain(DATA)
    expect(reminderWrites(o)).toEqual([])
  })

  test('while a part of an earlier audit is emptied, with no further one emptied', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/s.jsonl', [row('a', 0, { w: 9 })])
    for (const name of ['audit-2.jsonl', 'audit-3.jsonl']) o.files.set(`${DATA}/${name}`, { bytes: bytesOf(EARLIER), mtimeMs: NOW })
    await allowed($)
    const emptying = gate()
    // the first write is that of this audit's file
    let writes = 0
    o.holdWrite = () => (writes++ === 0 ? Promise.resolve() : emptying.wait())
    await stopAt(o, emptying, () => analyze($))
    expect(seenOf(o, 'fs.write').map((input) => input.path)).toEqual([FILE, `${DATA}/audit-2.jsonl`])
    expect(reminderWrites(o)).toEqual([])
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

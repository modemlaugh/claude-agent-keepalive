// which files are read, and how: docs/design.md, "Which files".
import { describe, expect, test } from 'claude-code/testing'
import { T, bytesOf, row } from './optimize-fixtures'
import {
  DAY,
  NOW,
  ROOT,
  TEXTS,
  analyze,
  cells,
  command,
  couldNotRead,
  gate,
  listed,
  log,
  look,
  lossy,
  opened,
  optimize,
  prompt,
  report,
  seenOf,
} from './optimize-harness'
import type { Optimize } from './optimize-harness'

const RANGE = 4_194_304
const LONG = { timeoutMs: 30_000 }

/** the ranges asked of one log */
const ranges = (o: Optimize, path: string) =>
  seenOf(o, 'fs.read').flatMap((one) => (one.path === `${ROOT}/${path}` ? [[one.as, one.offset, one.length]] : []))

/** a user's row of this many bytes, with its newline */
const filler = (bytes: number): string => {
  const [start, end] = ['{"type":"user","message":{"content":"', '"}}']
  return `${start}${'x'.repeat(bytes - start.length - end.length - 1)}${end}`
}

const main = (id: string, at: number, w = 100_000) => row(id, at, { w })

describe('a file is read in ranges', () => {
  test('one larger than a range is read whole, with a row and a character across the edge', LONG, async ($, on) => {
    const o = await optimize($, on)
    const [a, b] = lossy('/p/é') as [string, string]
    const bytes = log(o, 'y/s.jsonl', [filler(RANGE - 1 - bytesOf(a.slice(0, a.indexOf('é'))).length), a, b])
    expect([...bytes.subarray(RANGE - 1, RANGE + 1)]).toEqual([...bytesOf('é')])
    expect((await report($)).split('\n').find(line => line.includes('| "/p/é" |'))).toContain('| 2 |')
    expect(ranges(o, 'y/s.jsonl')).toEqual([
      ['bytes', 0, RANGE],
      ['bytes', RANGE, bytes.length - RANGE],
    ])
  })

  test('one of exactly one range is asked for once, an empty one not at all', LONG, async ($, on) => {
    const o = await optimize($, on)
    const a = main('a', 0)
    log(o, 'p/one.jsonl', [filler(RANGE - a.length - 1), a])
    log(o, 'p/none.jsonl', [])
    const text = await report($)
    expect(ranges(o, 'p/one.jsonl')).toEqual([['bytes', 0, RANGE]])
    expect(ranges(o, 'p/none.jsonl')).toEqual([])
    expect(text).toContain('(UTC), 2 session logs.')
    expect(couldNotRead(text)).toBe('- What could not be read: 0 logs, 0 folders, 0 rows.')
    expect(cells(text, 'Main conversations').slice(2, 4)).toEqual(['1', '1'])
  })

  test('what was added since the look is not read', async ($, on) => {
    const o = await optimize($, on)
    const before = log(o, 'p/s.jsonl', [main('a', 0), main('b', 1)])
    await command($)
    await look($)
    log(o, 'p/s.jsonl', [main('a', 0), main('b', 1), main('c', 2)])
    await prompt($)
    expect(cells(await analyze($), 'Main conversations')[3]).toBe('2')
    expect(ranges(o, 'p/s.jsonl')).toEqual([['bytes', 0, before.length]])
  })

  test('a file that became shorter gives the rows it still has', async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/s.jsonl', [main('a', 0), main('b', 1)])
    await command($)
    await look($)
    log(o, 'p/s.jsonl', [main('a', 0)])
    await prompt($)
    const text = await analyze($)
    expect(couldNotRead(text)).toBe('- What could not be read: 0 logs, 0 folders, 0 rows.')
    expect(cells(text, 'Main conversations')[3]).toBe('1')
  })

  test('a range that is not full is the end of the file: no later one is asked for', LONG, async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/s.jsonl', [main('a', 0), filler(RANGE), main('b', 1), filler(2 * RANGE)])
    await command($)
    await look($)
    log(o, 'p/s.jsonl', [main('a', 0), filler(RANGE), main('b', 1)])
    await prompt($)
    const text = await analyze($)
    expect(ranges(o, 'p/s.jsonl').map(([, offset]) => offset)).toEqual([0, RANGE])
    expect(couldNotRead(text)).toBe('- What could not be read: 0 logs, 0 folders, 0 rows.')
    expect(cells(text, 'Main conversations')[3]).toBe('2')
  })
})

describe('what cannot be read is counted and passed over', () => {
  test('a file, whole, when one of its ranges fails', LONG, async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/good.jsonl', [main('a', 0)])
    log(o, 'p/half.jsonl', [main('b', 0), filler(2 * RANGE)])
    o.fails = (event, input) => event === 'fs.read' && input.offset === RANGE
    const text = await report($)
    expect(text).toContain('(UTC), 1 session log.')
    expect(couldNotRead(text)).toBe('- What could not be read: 1 log, 0 folders, 0 rows.')
    expect(cells(text, 'Main conversations').slice(2, 4)).toEqual(['1', '1'])
    expect(ranges(o, 'p/half.jsonl').map(([, offset]) => offset)).toEqual([0, RANGE])
  })

  test('a file that is gone since the look', async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/a.jsonl', [main('a', 0)])
    log(o, 'p/b.jsonl', [main('b', 0)])
    await command($)
    await look($)
    o.files.delete(`${ROOT}/p/a.jsonl`)
    await prompt($)
    const text = await analyze($)
    expect(text).toContain('(UTC), 1 session log.')
    expect(couldNotRead(text)).toBe('- What could not be read: 1 log, 0 folders, 0 rows.')
  })

  test('broken rows, over all logs', async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/a.jsonl', ['{broken', main('a', 0)])
    log(o, 'p/b.jsonl', [main('b', 0), '{broken'])
    const text = await report($)
    expect(couldNotRead(text)).toBe('- What could not be read: 0 logs, 0 folders, 2 rows.')
    expect(cells(text, 'Main conversations').slice(2, 4)).toEqual(['2', '2'])
  })

  test('a folder that cannot be listed', async ($, on) => {
    const o = await optimize($, on)
    log(o, 'a/s.jsonl', [main('a', 0)])
    log(o, 'b/s.jsonl', [main('b', 0)])
    o.fails = (event, input) => event === 'fs.list' && input.path === `${ROOT}/b`
    await command($)
    const lines = (await look($)).split('\n')
    expect(lines[0]).toContain('1 session log was modified')
    expect(lines[1]).toBe('1 folder could not be listed: its logs are not counted.')
    await prompt($)
    expect(couldNotRead(await analyze($))).toBe('- What could not be read: 0 logs, 1 folder, 0 rows.')
  })
})

describe('which logs there are', () => {
  test('the look says how large they are together', async ($, on) => {
    const o = await optimize($, on)
    for (const [path, size] of [['p/a.jsonl', 2_000_000], ['p/b.jsonl', 3_000_000]] as const)
      o.files.set(`${ROOT}/${path}`, { bytes: new Uint8Array(size), mtimeMs: NOW - DAY })
    expect(await look($)).toContain('2 session logs were modified in the last 30 days, 5 MB in all.')
  })

  test('those at any depth, and no other file and no link', async ($, on) => {
    const o = await optimize($, on)
    for (const path of ['a/x.jsonl', 'a/s/subagents/d/y.jsonl', 'a/notes.txt', 'a/z.jsonl.bak']) log(o, path, [])
    o.links.add(`${ROOT}/a/link.jsonl`)
    o.links.add(`${ROOT}/a/more`)
    await command($)
    expect(await look($)).toContain('2 session logs were modified')
    expect(listed(o).sort()).toEqual([ROOT, `${ROOT}/a`, `${ROOT}/a/s`, `${ROOT}/a/s/subagents`, `${ROOT}/a/s/subagents/d`])
  })

  test("a log modified at the window's start counts, one 1 ms older does not", async ($, on) => {
    const o = await optimize($, on)
    log(o, 'p/in.jsonl', [], NOW - 30 * DAY)
    log(o, 'p/out.jsonl', [], NOW - 30 * DAY - 1)
    await command($)
    expect(await look($)).toContain('1 session log was modified in the last 30 days')
  })

  test("only the path below the projects folder says that a log is a helper's", async ($, on) => {
    const o = await optimize($, on)
    o.env = { CLAUDE_CONFIG_DIR: '/c/subagents' }
    for (const path of ['p/s.jsonl', 'p/s/subagents/x.jsonl'])
      o.files.set(`/c/subagents/projects/${path}`, { bytes: bytesOf(main(path, 0)), mtimeMs: NOW - DAY })
    const text = await report($)
    expect(cells(text, 'Main conversations').slice(2, 4)).toEqual(['1', '1'])
    expect(cells(text, 'Helpers').slice(2, 4)).toEqual(['1', '1'])
  })

  test('with no projects folder there are none', async ($, on) => {
    const o = await optimize($, on)
    await command($)
    const lines = (await look($)).split('\n')
    expect(listed(o)).toEqual([ROOT])
    expect(lines[0]).toBe('No session log was modified in the last 30 days.')
    expect(lines.at(-1)).toBe('Tell the user that there is nothing to read, and stop.')
  })

  for (const [name, env, folder] of [
    ['CLAUDE_CONFIG_DIR', { CLAUDE_CONFIG_DIR: '/c/', HOME: '/h', USERPROFILE: '/w' }, '/c/projects'],
    ['HOME, when that is not set', { HOME: '/h', USERPROFILE: '/w' }, '/h/.claude/projects'],
    ['USERPROFILE, when HOME is empty', { HOME: '', USERPROFILE: '/w' }, '/w/.claude/projects'],
    ['HOME, when that is the root', { HOME: '/' }, '/.claude/projects'],
  ] as const) {
    test(`the configuration folder comes from ${name}`, async ($, on) => {
      const o = await optimize($, on)
      o.env = env
      await command($)
      await look($)
      expect(listed(o)).toEqual([folder])
    })
  }

  test('the look names the folder that it listed, and the settings file beside it', async ($, on) => {
    const o = await optimize($, on)
    o.env = { CLAUDE_CONFIG_DIR: '/h/work/', HOME: '/h' }
    o.files.set('/h/work/projects/p/s.jsonl', { bytes: new Uint8Array(1), mtimeMs: NOW - DAY })
    await command($)
    expect((await look($)).split('\n')[1]).toBe(
      'Where: "~/work/projects", the logs of all projects on this computer. The user\'s settings file: "~/work/settings.json".',
    )
  })

  test('without a configuration folder nothing is listed', async ($, on) => {
    const o = await optimize($, on)
    o.env = {}
    await command($)
    expect(await look($)).toBe(TEXTS.NO_FOLDER)
    expect(listed(o)).toEqual([])
    await prompt($)
    expect(await analyze($)).toBe(TEXTS.NO_LOOK)
  })
})

describe("the window is the look's", () => {
  test('also when time has passed at the analyze', async ($, on) => {
    const o = await optimize($, on)
    // the first row stands at the window's start, to the millisecond
    log(o, 'p/s.jsonl', [main('a', (NOW - 30 * DAY - T) / 1000), main('b', 0)])
    await command($)
    await look($)
    await prompt($)
    o.w.clockShift = (o.w.clockShift ?? 0) + 3_600_000
    const text = await analyze($)
    expect(text).toContain('\nFrom 2026-11-22 to 2026-12-22 (UTC), 1 session log.')
    expect(cells(text, 'Main conversations')[3]).toBe('2')
  })
})

describe('how much runs at once', () => {
  test('at most four files are read, and at most eight folders listed', async ($, on) => {
    const o = await optimize($, on)
    for (let n = 0; n < 20; n++) log(o, `f${n}/s.jsonl`, [main(`m${n}`, 0)])
    await command($)
    const listing = gate()
    o.holdList = (input) => (input.path === ROOT ? undefined : listing.wait())
    const looking = look($)
    await listing.reached
    await o.w.clock.settle()
    expect(listing.count).toBe(8)
    listing.open()
    expect(await looking).toContain('20 session logs were modified')
    await prompt($)
    const reading = gate()
    o.holdRead = reading.wait
    const analyzing = analyze($)
    await reading.reached
    await o.w.clock.settle()
    expect(reading.count).toBe(4)
    reading.open()
    expect(await analyzing).toContain('(UTC), 20 session logs.')
    expect(opened(o)).toHaveLength(20)
  })
})

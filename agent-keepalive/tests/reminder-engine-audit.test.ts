// the date that an audit leaves for the reminder: docs/design.md, "The
// reminder", "When an audit is due", and "The OK", the end of an audit.
import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { startAgain } from './engine-harness'
import { row } from './optimize-fixtures'
import {
  DAY,
  ERROR_WORDS,
  NOW,
  ROOT,
  TEXTS,
  analyze,
  call,
  command,
  gate,
  interrupt,
  late,
  log,
  look,
  optimize,
  prompt,
  reminderWrites,
  report,
  seen,
  stopper,
} from './optimize-harness'
import type { Optimize } from './optimize-harness'
import { beside, popups, stored } from './reminder-harness'

const WITH_STOPPER = { plugins: [stopper], timeoutMs: 20_000 }
const TITLE = '# Prompt cache lifetime: the last 30 days'
const NO_LOG = 'No session log was modified in the last 30 days.\nTell the user that there is nothing to read, and stop.'

/** one log with a run */
const oneLog = (o: Optimize) => log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
/** a log from before the window: `projects/` is there, and the look finds no log */
const oldLog = (o: Optimize) => log(o, 'p/old.jsonl', [], NOW - 40 * DAY)

/** the command, a look and a person's prompt */
async function allowed($: Engine) {
  await command($)
  await look($)
  await prompt($)
}

describe('an audit that gave its report', () => {
  test('writes the time of its end, after the file, so that the next start shows no pop-up', async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    o.holdWrite = async () => void (o.w.clockShift! += 5_000)
    expect(await report($)).toContain(TITLE)
    expect(stored(o.w)).toEqual({ auditAt: NOW + 5_000 })
    const order = seen(o).flatMap(({ event, input }) =>
      event === 'fs.write' || (event === 'store.set' && input.key === 'reminder') ? [event] : [],
    )
    expect(order).toEqual(['fs.write', 'store.set'])
    await startAgain($, true)
    await o.w.clock.settle()
    expect(popups(o)).toEqual([])
  })

  test("keeps the user's choice beside its date", async ($, on) => {
    const o = await optimize($, on, { store: { reminder: { days: 7, isOn: false, shownAt: 5 } } })
    oneLog(o)
    await report($)
    expect(stored(o.w)).toEqual({ days: 7, isOn: false, shownAt: 5, auditAt: NOW })
  })
})

describe('an audit that did not give its report writes no date', () => {
  for (const [what, way, text] of [
    [
      'analyze with no command',
      async ($: Engine) => {
        await prompt($)
        return analyze($)
      },
      TEXTS.NO_COMMAND,
    ],
    [
      'analyze before a look',
      async ($: Engine) => {
        await command($)
        await prompt($)
        return analyze($)
      },
      TEXTS.NO_LOOK,
    ],
    [
      'analyze with no answer since the look',
      async ($: Engine) => {
        await command($)
        await look($)
        return analyze($)
      },
      TEXTS.NO_ANSWER,
    ],
    [
      "a subagent's call",
      async ($: Engine) => {
        await allowed($)
        return call($, { action: 'analyze', agentId: 'a1' })
      },
      TEXTS.SUBAGENT,
    ],
    [
      'an unknown action',
      async ($: Engine) => {
        await allowed($)
        return call($, { action: 'scan' })
      },
      TEXTS.BAD_ACTION,
    ],
    [
      'days out of range',
      async ($: Engine) => {
        await command($)
        return look($, 0)
      },
      TEXTS.BAD_DAYS,
    ],
  ] as const) {
    test(`a refusal: ${what}`, async ($, on) => {
      const o = await optimize($, on)
      oneLog(o)
      expect(await way($)).toBe(text)
      expect(reminderWrites(o)).toEqual([])
    })
  }

  test('a look with no configuration folder', async ($, on) => {
    const o = await optimize($, on)
    o.env = {}
    await command($)
    expect(await look($)).toBe(TEXTS.NO_FOLDER)
    expect(reminderWrites(o)).toEqual([])
  })

  test('an analyze with no configuration folder', async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    await allowed($)
    o.env = {}
    expect(await analyze($)).toBe(TEXTS.NO_FOLDER)
    expect(reminderWrites(o)).toEqual([])
  })

  test('an analyze that is stopped while it reads', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    await allowed($)
    const reading = gate()
    o.holdRead = reading.wait
    const { answer } = await interrupt(o, reading, () => analyze($))
    expect(answer).toBe('stopped from above')
    expect(late(o)).toEqual([expect.objectContaining({ text: `late: ${TEXTS.STOPPED}` })])
    expect(reminderWrites(o)).toEqual([])
  })

  test('a look with no log that is stopped', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    oldLog(o)
    await command($)
    const listing = gate()
    o.holdList = listing.wait
    const { answer } = await interrupt(o, listing, () => look($))
    expect(answer).toBe('stopped from above')
    expect(late(o)).toEqual([expect.objectContaining({ text: `late: ${TEXTS.STOPPED}` })])
    expect(reminderWrites(o)).toEqual([])
  })

  test('an analyze whose round ends while a read is held', async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    await allowed($)
    const reading = gate()
    o.holdRead = reading.wait
    const running = analyze($)
    await reading.reached
    await command($)
    reading.open()
    expect(await running).toBe(TEXTS.STOPPED)
    expect(reminderWrites(o)).toEqual([])
  })

  test('an analyze that is stopped while the file is written, before its date', WITH_STOPPER, async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    await allowed($)
    const writing = gate()
    o.holdWrite = writing.wait
    const { answer } = await interrupt(o, writing, () => analyze($))
    expect(answer).toBe('stopped from above')
    expect(late(o)).toEqual([expect.objectContaining({ text: `late: ${TEXTS.STOPPED}` })])
    expect(reminderWrites(o)).toEqual([])
  })
})

describe('a date that cannot be written changes nothing of the report', () => {
  for (const event of ['store.get', 'store.set']) {
    test(`when ${event} fails`, async ($, on) => {
      const o = await optimize($, on)
      oneLog(o)
      o.fails = (name, input) => name === event && input.key === 'reminder'
      const broken = await report($)
      expect(stored(o.w)).toBeUndefined()
      o.fails = () => false
      expect(broken).toBe(await analyze($))
      expect(broken).not.toContain(ERROR_WORDS)
    })
  }

  test('when the clock fails at the read that dates the audit, and the stored dates stay', async ($, on) => {
    const dates = { auditAt: NOW - 3 * DAY, shownAt: NOW - 9 * DAY }
    const o = await optimize($, on, { store: { reminder: dates } })
    oneLog(o)
    let reads = 0
    // the date is read after the file is written
    o.holdWrite = async () => {
      o.w.onClockNow = () => {
        if (++reads === 1) throw new Error('the clock is not available in the test')
      }
    }
    expect(await report($)).toContain(TITLE)
    expect(reads).toBe(1)
    expect(reminderWrites(o)).toEqual([])
    expect(stored(o.w)).toEqual(dates)
  })
})

describe('a choice that comes while the date is written', () => {
  for (const [what, theirs] of [
    ['the reminder turned off', { days: 30, isOn: false }],
    ['another number of days', { days: 7, isOn: true }],
  ] as const) {
    test(`stays, with the date: ${what}`, async ($, on) => {
      const o = await optimize($, on, { store: { reminder: { days: 30, isOn: true } } })
      oneLog(o)
      let writes = 0
      // between the date's read and its write
      o.onReminderWrite = () => {
        if (++writes === 1) beside(o.w, theirs)
      }
      await report($)
      expect(stored(o.w)).toEqual({ ...theirs, auditAt: NOW })
    })
  }

  test('before each of three tries stays, with no date, and the report is given', async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    const theirs = [{ days: 7 }, { days: 14 }, { days: 90 }]
    let writes = 0
    o.onReminderWrite = () => beside(o.w, theirs[writes++])
    expect(await report($)).toContain(TITLE)
    expect(writes).toBe(3)
    expect(stored(o.w)).toEqual({ days: 90 })
  })
})

describe('a call that is stopped while its date is written finishes', () => {
  for (const event of ['store.get', 'store.set']) {
    test(`an abort while ${event} is held`, WITH_STOPPER, async ($, on) => {
      const o = await optimize($, on)
      oneLog(o)
      await allowed($)
      const dating = gate()
      o.holdReminder = (name) => (name === event ? dating.wait() : undefined)
      await interrupt(o, dating, () => analyze($))
      expect(late(o)).toEqual([expect.objectContaining({ text: expect.stringContaining(`late: ${TITLE}`) })])
      expect(stored(o.w)).toEqual({ auditAt: NOW })
    })

    test(`the command typed again while ${event} is held`, async ($, on) => {
      const o = await optimize($, on)
      oneLog(o)
      await allowed($)
      const dating = gate()
      o.holdReminder = (name) => (name === event ? dating.wait() : undefined)
      const running = analyze($)
      await dating.reached
      await command($)
      dating.open()
      expect(await running).toContain(TITLE)
      expect(stored(o.w)).toEqual({ auditAt: NOW })
    })
  }
})

describe('a look that finds no log counts as an audit', () => {
  for (const state of ['typed', 'looked', 'answered']) {
    test(`in the state ${state}, and writes its date before it answers`, async ($, on) => {
      const o = await optimize($, on)
      oldLog(o)
      await command($)
      if (state !== 'typed') {
        oneLog(o)
        await look($)
        if (state === 'answered') await prompt($)
        o.files.delete(`${ROOT}/p/s.jsonl`)
      }
      const dating = gate()
      o.holdReminder = (name) => (name === 'store.set' ? dating.wait() : undefined)
      let answer: string | undefined
      const running = look($).then((text) => (answer = text))
      await o.w.clock.settle()
      expect(dating.count).toBe(1)
      expect(answer).toBeUndefined()
      dating.open()
      await running
      expect(answer).toBe(NO_LOG)
      expect(stored(o.w)).toEqual({ auditAt: NOW })
    })
  }
})

describe('any other look writes no date', () => {
  test('one that finds a log', async ($, on) => {
    const o = await optimize($, on)
    oneLog(o)
    await command($)
    await look($)
    await prompt($)
    await look($)
    expect(reminderWrites(o)).toEqual([])
  })

  test('one with no log that comes without the command', async ($, on) => {
    const o = await optimize($, on)
    oldLog(o)
    await look($)
    expect(reminderWrites(o)).toEqual([])
  })
})

import { beside, NOW as AUDIT_NOW } from './reminder-harness'
import { expect, test } from 'claude-code/testing'
import { start, stored, NOW } from './reminder-harness'
import { startAgain } from './engine-harness'
import { POPUP } from '../hooks/core/reminder'
for (const [label, reminder, count] of [
 ['no audit', undefined, 1], ['off', { isOn: false }, 0],
 ['before due', { auditAt: NOW - 29 * 86400000 }, 0],
 ['at due', { auditAt: NOW - 30 * 86400000 }, 1],
 ['future audit', { auditAt: NOW + 86400000 }, 0],
] as const) test(`a session with ${label} shows ${count} reminders`, async ($, on) => {
 const o = await start($, on, { reminder })
 expect(o.w.toasts).toEqual(count ? [POPUP.text] : [])
 if (label === 'future audit') expect(stored(o.w)).toEqual({ auditAt: NOW })
 await startAgain($, true)
 await o.w.clock.settle()
 expect(o.w.toasts).toHaveLength(count)
})
test('a session without a person reads no reminder', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 expect(o.w.storeKeys).not.toContain('reminder')
})
test('the reminder returns only after its claim but session start can finish before it', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 let release!: () => void
 const held = new Promise<void>(resolve => { release = resolve })
 o.w.onClockNow = () => held
 await startAgain($, true)
 expect(o.w.toasts).toEqual([])
 release()
 await o.w.clock.settle()
 expect(o.w.toasts).toEqual([POPUP.text])
})
test('the daily limit lasts a full twenty four hours', async ($, on) => {
 const o = await start($, on)
 for (const elapsed of [3600000, 86340000, 86400000]) {
  o.w.clockShift = NOW + elapsed - o.w.clock.now()
  await startAgain($, true)
  await o.w.clock.settle()
  expect(o.w.toasts).toHaveLength(elapsed < 86400000 ? 1 : 2)
 }
})
test('a concurrent session wins the claim and this start does not retry', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 let count = 0
 o.onReminderWrite = () => { count++; beside(o.w, { shownAt: NOW }) }
 await startAgain($, true)
 await o.w.clock.settle()
 expect(count).toBe(1)
 expect(o.w.toasts).toEqual([])
 expect(stored(o.w)).toEqual({ shownAt: NOW })
})
test('two starts together show a single reminder', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 await Promise.all([startAgain($, true), startAgain($, true)])
 await o.w.clock.settle()
 expect(o.w.toasts).toEqual([POPUP.text])
})
for (const event of ['store.get', 'store.set']) test(`a failed ${event} shows no reminder`, async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 o.fails = name => name === event
 await startAgain($, true)
 await o.w.clock.settle()
 expect(o.w.toasts).toEqual([])
})
for (const version of ['2.1.338', 'throws']) test(`an unsupported version ${version} only shows its version warning`, async ($, on) => {
 const o = await start($, on, { version })
 expect(o.w.toasts).toHaveLength(1)
 expect(o.w.toasts[0]).toContain('2.1.339')
 expect(o.w.storeKeys).toEqual([])
})
test('a reminder toast lasts fifteen seconds', async ($, on) => {
 const o = await start($, on)
 const calls = o.heard.filter(one => one.event === 'ui.toast')
 expect(calls).toHaveLength(1)
 expect(calls[0]!.input).toMatchObject({ text: POPUP.text, timeoutMs: 15000 })
})
test('a failed clock read shows no reminder', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 o.w.onClockNow = () => { throw new Error('MARK-error') }
 await startAgain($, true)
 await o.w.clock.settle()
 expect(o.w.toasts).toEqual([])
 expect(o.w.storeKeys).not.toContain('reminder')
})

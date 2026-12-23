import { command } from './optimize-harness'
import { beside, NOW as AUDIT_NOW } from './reminder-harness'
import { expect, test } from 'claude-code/testing'
import { start, stored, type } from './reminder-harness'
import { REMINDER_TEXTS } from '../hooks/core/reminder'
for (const name of ['agent-keepalive', 'agent-keepalive:agent-keepalive'])
 for (const arg of ['', '1', '365', 'off', 'on']) test(`the command ${name} reminder ${arg} answers without running the skill`, async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 const result = await type($, arg, name)
 expect(result.isTextDisplayOnly).toBe(true)
 expect(o.commands).toEqual([])
 if (arg === 'off') expect(stored(o.w)).toEqual({ isOn: false })
 if (arg === '1' || arg === '365') expect(stored(o.w)).toEqual({ days: Number(arg), isOn: true })
})
for (const arg of ['0', '366', '1.5', 'soon', '030', 'OFF', '7 on']) test(`the invalid reminder argument ${arg} reads nothing`, async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 const before = o.w.storeKeys.length
 expect((await type($, arg)).text).toBe(REMINDER_TEXTS.FORMS)
 expect(o.w.storeKeys.length).toBe(before)
})
for (const event of ['store.get', 'store.set', 'clock.now']) test(`a failed ${event} reports that the choice was not saved`, async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 if (event === 'clock.now') o.w.onClockNow = () => { throw new Error('MARK-error') }
 else o.fails = name => name === event
 expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
 expect(stored(o.w)).toBeUndefined()
})
test('a failed state read says that the state is unknown', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 o.fails = event => event === 'store.get'
 expect((await type($)).text).toBe(REMINDER_TEXTS.NOT_READ)
})
test('a command retries a lost write with the other sessions audit date', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 let count = 0
 o.onReminderWrite = () => { if (count++ === 0) beside(o.w, { auditAt: AUDIT_NOW - 1000 }) }
 expect((await type($, '7')).text).toContain('Saved.')
 expect(count).toBe(2)
 expect(stored(o.w)).toEqual({ auditAt: AUDIT_NOW - 1000, days: 7, isOn: true })
})
test('a command gives up after three conflicting writes', async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 let count = 0
 o.onReminderWrite = () => { count++; beside(o.w, { days: 90 }) }
 expect((await type($, '7')).text).toBe(REMINDER_TEXTS.NOT_SAVED)
 expect(count).toBe(3)
 expect(stored(o.w)).toEqual({ days: 90 })
})
test('the reminder makes no model call and opens no session logs', async ($, on) => {
 const o = await start($, on)
 const before = o.heard.length
 for (const arg of ['', '7', 'off', 'on', 'bad']) await type($, arg)
 const calls = o.heard.slice(before)
 for (const event of ['model.complete', 'agent.spawn', 'settings.read', 'fs.write', 'fs.read', 'fs.list'])
  expect(calls.filter(call => call.event === event)).toEqual([])
})
for (const arg of ['', 'help', 'Reminder']) test(`the ordinary command ${arg} reaches the skill`, async ($, on) => {
 const o = await start($, on, { isInteractive: false })
 expect((await command($, arg)).text).toBe('the command ran')
 expect(o.w.storeKeys).not.toContain('reminder')
})
for (const version of ['2.1.338', 'throws']) test(`an unsupported copy ${version} passes reminder to the skill`, async ($, on) => {
 const o = await start($, on, { isInteractive: false, version })
 expect((await type($)).text).toBe('the command ran')
 expect(o.w.storeKeys).toEqual([])
})

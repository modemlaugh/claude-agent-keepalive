import { beside, NOW as AUDIT_NOW } from './reminder-harness'
import { expect, test } from 'claude-code/testing'
import { optimize, command, look, report, log, NOW, analyze, prompt } from './optimize-harness'
import { row } from './optimize-fixtures'
test('a report records its date and keeps the choice', async ($, on) => {
 const o = await optimize($, on, { store: { reminder: { days: 7, isOn: false, shownAt: 5 } } })
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 await report($)
 expect(o.w.store.get('reminder')).toEqual({ days: 7, isOn: false, shownAt: 5, auditAt: NOW })
})
test('an empty look records a date only after the command', async ($, on) => {
 const o = await optimize($, on)
 await look($)
 expect(o.w.store.get('reminder')).toBeUndefined()
 await command($)
 await look($)
 expect(o.w.store.get('reminder')).toEqual({ auditAt: NOW })
})
test('the reminder command keeps consent for the audit', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 await command($); await look($); await prompt($)
 await command($, 'reminder 7')
 expect(await analyze($)).toContain('# Prompt cache lifetime')
})
for (const event of ['store.get', 'store.set']) test(`an audit with a failed ${event} still gives its report`, async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 o.fails = name => name === event
 expect(await report($)).toContain('# Prompt cache lifetime')
 expect(o.w.store.get('reminder')).toBeUndefined()
})
for (const choice of [{ isOn: false }, { days: 7 }]) test(`an audit preserves a concurrent choice ${JSON.stringify(choice)}`, async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 let count = 0
 o.onReminderWrite = () => { if (count++ === 0) beside(o.w, choice) }
 await report($)
 expect(o.w.store.get('reminder')).toEqual({ ...choice, auditAt: NOW })
})
test('an audit with three conflicting writes leaves the latest choice', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 let count = 0
 o.onReminderWrite = () => { count++; beside(o.w, { days: 90 }) }
 expect(await report($)).toContain('# Prompt cache lifetime')
 expect(count).toBe(3)
 expect(o.w.store.get('reminder')).toEqual({ days: 90 })
})
for (const event of ['store.get', 'store.set']) test(`a new round during the dates ${event} still returns the report`, async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 let entered!: () => void
 let release!: () => void
 const waiting = new Promise<void>(resolve => { entered = resolve })
 const held = new Promise<void>(resolve => { release = resolve })
 o.holdReminder = name => { if (name === event) { entered(); return held } }
 const result = report($)
 await waiting
 await command($)
 release()
 expect(await result).toContain('# Prompt cache lifetime')
 expect(o.w.store.get('reminder')).toEqual({ auditAt: NOW })
})
for (const state of ['typed', 'looked', 'answered']) test(`an empty look in state ${state} records the audit`, async ($, on) => {
 const o = await optimize($, on)
 await command($)
 if (state !== 'typed') {
  log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
  await look($)
  if (state === 'answered') await prompt($)
  o.files.clear()
 }
 await look($)
 expect(o.w.store.get('reminder')).toEqual({ auditAt: NOW })
})

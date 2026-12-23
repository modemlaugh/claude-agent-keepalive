import { expect, test } from 'claude-code/testing'
import { optimize, log, report, NOW, command, TEXTS, analyze, look, prompt } from './optimize-harness'
import { DATA, startAgain } from './engine-harness'
import { row } from './optimize-fixtures'

test('an audit writes its runs and names the file and its window', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 const text = await report($)
 const file = o.w.files.get(`${DATA}/audit.jsonl`)
 expect(file).toBeDefined()
 expect(file!.trim().split('\n')).toHaveLength(2)
 expect(text).toContain(`${DATA}/audit.jsonl`)
 expect(text).toContain(new Date(NOW).toISOString())
})

test('a later audit replaces the old runs', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/old.jsonl', [row('old', 0, { w: 100000, cwd: '/old' })])
 await report($)
 o.files.clear()
 log(o, 'p/new.jsonl', [row('new', 0, { w: 100000, cwd: '/new' })])
 await report($)
 const file = o.w.files.get(`${DATA}/audit.jsonl`)!
 expect(file).not.toContain('/old')
 expect(file).toContain('/new')
 expect(o.w.writes.filter(write => write.path === `${DATA}/audit.jsonl`)).toHaveLength(2)
})

test('a run that never wrote leaves only the audit line', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 0 })])
 expect(await report($)).toContain('0 runs')
 expect(o.w.files.get(`${DATA}/audit.jsonl`)!.trim().split('\n')).toHaveLength(1)
})

test('a failed write leaves the report and the audit date', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 o.fails = event => event === 'fs.write'
 const text = await report($)
 expect(text).toContain('It could not be written.')
 expect(text).not.toContain('MARK')
 expect(o.w.store.get('reminder')).toEqual({ auditAt: NOW })
})
for (const hookEnv of [{}, { CLAUDE_PLUGIN_DATA: '' }, 'throws'] as (Record<string, string> | 'throws')[])
 test(`a missing data folder ${JSON.stringify(hookEnv)} leaves a report`, async ($, on) => {
 const o = await optimize($, on, { hookEnv })
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 expect(await report($)).toContain('It could not be written.')
 expect(o.w.writes).toEqual([])
})

test('a thousand runs are written in one call', { timeoutMs: 20000 }, async ($, on) => {
 const o = await optimize($, on)
 for (let i = 0; i < 1000; i++) log(o, `p/${i}.jsonl`, [row(`m${i}`, 0, { w: 100000 })])
 await report($)
 const writes = o.w.writes.filter(write => write.path === `${DATA}/audit.jsonl`)
 expect(writes).toHaveLength(1)
 expect(writes[0]!.text.trim().split('\n').map(line => JSON.parse(line))).toHaveLength(1001)
})

test('a new round during a write gives no report or date', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 let entered!: () => void
 let release!: () => void
 const writing = new Promise<void>(resolve => { entered = resolve })
 const held = new Promise<void>(resolve => { release = resolve })
 o.holdWrite = () => { entered(); return held }
 const answer = report($)
 await writing
 await command($)
 release()
 expect(await answer).toBe(TEXTS.STOPPED)
 expect(o.w.store.get('reminder')).toBeUndefined()
})
test('a refused analyze and a look open and write no file', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 expect(await analyze($)).toBe(TEXTS.NO_COMMAND)
 await command($)
 expect(await analyze($)).toBe(TEXTS.NO_LOOK)
 await look($)
 expect(await analyze($)).toBe(TEXTS.NO_ANSWER)
 expect(o.w.writes).toEqual([])
 expect(o.heard.filter(one => one.event === 'fs.read')).toEqual([])
})
test('session cleanup leaves the audit file alone', async ($, on) => {
 const o = await optimize($, on)
 o.w.files.set(`${DATA}/audit.jsonl`, 'previous audit')
 await startAgain($)
 await o.w.clock.settle()
 expect(o.w.files.get(`${DATA}/audit.jsonl`)).toBe('previous audit')
 expect(o.heard.filter(one => one.event === 'fs.remove' && one.input.path === `${DATA}/audit.jsonl`)).toEqual([])
})
test('an audit stopped while reading keeps the previous file and no date', async ($, on) => {
 const o = await optimize($, on)
 o.w.files.set(`${DATA}/audit.jsonl`, 'previous')
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 let entered!: () => void
 let release!: () => void
 const waiting = new Promise<void>(resolve => { entered = resolve })
 const held = new Promise<void>(resolve => { release = resolve })
 o.holdRead = () => { entered(); return held }
 const result = report($)
 await waiting
 await command($)
 release()
 expect(await result).toBe(TEXTS.STOPPED)
 expect(o.w.files.get(`${DATA}/audit.jsonl`)).toBe('previous')
 expect(o.w.store.get('reminder')).toBeUndefined()
})
test('overlapping audits each name their own window and the last write wins', async ($, on) => {
 const o = await optimize($, on)
 log(o, 'p/s.jsonl', [row('a', 0, { w: 100000 })])
 await command($); await look($); await prompt($)
 let entered!: () => void
 let release!: () => void
 const waiting = new Promise<void>(resolve => { entered = resolve })
 const held = new Promise<void>(resolve => { release = resolve })
 let first = true
 o.holdWrite = () => { if (first) { first = false; entered(); return held } return Promise.resolve() }
 const earlier = analyze($)
 await waiting
 o.w.clockShift! += 1000
 await look($); await prompt($)
 const later = await analyze($)
 release()
 const earlierText = await earlier
 expect(earlierText).toContain(new Date(NOW).toISOString())
 expect(later).toContain(new Date(NOW + 1000).toISOString())
 expect(JSON.parse(o.w.files.get(`${DATA}/audit.jsonl`)!.split('\n')[0]!).audit).toBe(new Date(NOW).toISOString())
})

// the file of numbers: docs/design.md, "The file of numbers".
import { describe, expect, test } from 'claude-code/testing'
import { DATA, acrossReload, startAgain } from './engine-harness'
import { bytesOf, row } from './optimize-fixtures'
import {
  DAY,
  FILE,
  NOW,
  TEXTS,
  analyze,
  audits,
  command,
  endings,
  gate,
  log,
  look,
  optimize,
  prompt,
  reminderWrites,
  report,
  seenOf,
  watcher,
  written,
} from './optimize-harness'

const WATCHED = { plugins: [watcher] }
const NOT_WRITTEN = '## The file of numbers\n\nIt could not be written. If one is there, it is of an earlier audit: do not use it.\n'

/** the first line of the file of an audit at `at` */
const firstLine = (at: number, runs: number) => `{"audit":"${new Date(at).toISOString()}","days":30,"runs":${runs},"part":1,"parts":1}`

test('an audit writes the numbers of each run to one file, which its report names', async ($, on) => {
  const o = await optimize($, on)
  log(o, 'p/s.jsonl', [row('A', 0, { w: 100_000 }), row('B', 600, { w: 100_000 })])
  const agent = 'code-reviewer'
  log(o, 'p/s/subagents/a.jsonl', [
    row('C', 0, { w: 100_000, agent }),
    row('D', 600, { r: 100_000, agent }),
    row('E', 1200, { w: 100_000, agent }),
  ])
  const text = await report($)
  expect(o.w.writes.map((write) => write.path)).toEqual([FILE])
  expect(written(o)).toBe(
    `${firstLine(NOW, 2)}\n` +
      '{"kind":"main","ttl":"5m","start":"2026-12-01T00:00:00.000Z","end":"2026-12-01T00:10:00.000Z","days":["2026-12-01"],"folder":"/p/a","requests":2,"waits":1,"lostWaits":1,"lostTokens":100000,"costs":{"asItWas":250000,"fiveMinutes":250000,"oneHour":205000},"models":[{"model":"claude-opus-5-6","readPrice":0.05,"isAssumed":false,"requests":2,"read":0,"write5m":200000,"write1h":0,"more5m":0,"more1h":-100000}]}\n' +
      '{"kind":"helper","ttl":"5m","start":"2026-12-01T00:00:00.000Z","end":"2026-12-01T00:20:00.000Z","days":["2026-12-01"],"folder":"/p/a","agentType":"code-reviewer","requests":3,"waits":2,"lostWaits":1,"lostTokens":100000,"costs":{"asItWas":265000,"fiveMinutes":375000,"oneHour":210000,"withPings":155000},"models":[{"model":"claude-opus-5-6","readPrice":0.05,"isAssumed":false,"requests":3,"read":100000,"write5m":200000,"write1h":0,"more5m":100000,"more1h":-100000,"morePings":-100000,"pinged":400000,"pingedThen":200000}]}\n',
  )
  expect(text).toContain(
    `"${FILE}" has the audit in its first line, 2026-12-22T12:00:00.000Z, and then one line of JSON for each run, 2 runs.`,
  )
  const byType = text.slice(text.indexOf('## By agent type'), text.indexOf('## By project folder'))
  expect(byType).toContain('| "code-reviewer" |')
})

test('the next audit writes over the file', async ($, on) => {
  const o = await optimize($, on)
  log(o, 'p/old.jsonl', [row('old', 0, { w: 100_000, cwd: '/p/old' })])
  await report($)
  o.files.clear()
  log(o, 'p/new.jsonl', [row('new', 0, { w: 100_000, cwd: '/p/new' })])
  await report($)
  const lines = written(o)!.split('\n').slice(1, -1)
  expect(lines.map((line) => JSON.parse(line).folder)).toEqual(['/p/new'])
  expect(o.w.writes.map((write) => write.path)).toEqual([FILE, FILE])
})

test('a window without a run leaves the first line alone in the file', async ($, on) => {
  const o = await optimize($, on)
  o.w.files.set(FILE, 'the file of an earlier audit\n')
  log(o, 'p/s.jsonl', [row('a', 0, { w: 0 })])
  expect(await report($)).toContain(', 0 runs.')
  expect(written(o)).toBe(`${firstLine(NOW, 0)}\n`)
})

test('a write that fails leaves the report, which says so, and is not tried again', WATCHED, async ($, on) => {
  const o = await optimize($, on)
  log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
  o.fails = (event) => event === 'fs.write'
  const text = await report($)
  expect(text).toContain('| Main conversations |')
  expect(text).toContain(NOT_WRITTEN)
  expect(text).not.toContain('audit.jsonl')
  // the error's words start with the marker
  expect(text).not.toContain('MARK')
  expect(endings(o)).toEqual(['agent-keepalive: returned', 'agent-keepalive: returned'])
  expect(seenOf(o, 'fs.write')).toHaveLength(1)
  expect(o.w.store.get('reminder')).toEqual({ auditAt: NOW })
})

describe('without a data folder there is no file, and the report says so', () => {
  for (const hookEnv of [{}, { CLAUDE_PLUGIN_DATA: '' }, 'throws'] as (Record<string, string> | 'throws')[]) {
    test(`with the hooks' environment ${JSON.stringify(hookEnv)}`, WATCHED, async ($, on) => {
      const o = await optimize($, on, { hookEnv })
      log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
      const text = await report($)
      expect(text).toContain('| Main conversations |')
      expect(text).toContain(NOT_WRITTEN)
      expect(text).not.toContain('audit.jsonl')
      expect(text).not.toContain('hook environment unavailable')
      expect(endings(o)).toEqual(['agent-keepalive: returned', 'agent-keepalive: returned'])
      expect(seenOf(o, 'fs.write')).toEqual([])
      expect(o.w.store.get('reminder')).toEqual({ auditAt: NOW })
    })
  }
})

test('a round that changes while the file is written gives no report and no date', async ($, on) => {
  const o = await optimize($, on)
  log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
  const writing = gate()
  o.holdWrite = writing.wait
  const answer = report($)
  await writing.reached
  await command($)
  writing.open()
  expect(await answer).toBe(TEXTS.STOPPED)
  expect(reminderWrites(o)).toEqual([])
})

test('a thousand runs are written in one call', { timeoutMs: 20_000 }, async ($, on) => {
  const o = await optimize($, on)
  for (let n = 0; n < 1000; n++) log(o, `p/${n}.jsonl`, [row(`m${n}`, 0, { w: 100_000 })])
  await report($)
  expect(audits(o)).toHaveLength(1)
  const lines = audits(o)[0]!.text.split('\n')
  expect(lines.pop()).toBe('')
  expect(lines.map((line) => JSON.parse(line))).toHaveLength(1001)
})

test("a session's start removes old logs of the plugin and leaves an old file of numbers", async ($, on) => {
  const o = await optimize($, on)
  const old = { bytes: bytesOf('{}\n'), mtimeMs: NOW - 40 * DAY }
  o.files.set(FILE, old)
  o.files.set(`${DATA}/logs/old.jsonl`, old)
  await startAgain($)
  await o.w.clock.settle()
  expect(seenOf(o, 'fs.remove').map((input) => input.path)).toEqual([`${DATA}/logs/old.jsonl`])
})

// two sessions are two copies of the plugin over one data folder. the second
// part is the session whose look came first, and whose file is written last.
acrossReload(
  'each report names the time of its own look, and the file that of the audit that wrote last',
  {},
  async ($, on, kept) => {
    const o = await optimize($, on, { kept, sessionId: 'session-2' })
    log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
    o.w.clockShift! += 60_000
    expect(await report($)).toContain(`in its first line, ${new Date(NOW + 60_000).toISOString()},`)
    return o.w
  },
  async ($, on, kept) => {
    const o = await optimize($, on, { kept })
    log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
    await command($)
    await look($)
    await prompt($)
    // the other session's audit is in the file, and this one writes after it
    o.w.clockShift! += 120_000
    expect(written(o)!.split('\n')[0]).toBe(firstLine(NOW + 60_000, 1))
    expect(await analyze($)).toContain(`in its first line, ${new Date(NOW).toISOString()},`)
    expect(written(o)!.split('\n')[0]).toBe(firstLine(NOW, 1))
  },
)

test('a stop while the data folder is asked for leaves the earlier file alone', async ($, on) => {
  const o = await optimize($, on)
  log(o, 'p/s.jsonl', [row('a', 0, { w: 100_000 })])
  const held = gate()
  o.holdEnv = held.wait
  const pending = report($)
  await held.reached
  await command($)
  held.open()
  expect(await pending).toBe(TEXTS.STOPPED)
  expect(audits(o)).toEqual([])
  expect(reminderWrites(o)).toEqual([])
})

for (const outcome of ['success', 'failure', 'stop']) test(`several parts: ${outcome}`, { timeoutMs: 300_000 }, async ($, on) => {
  const o = await optimize($, on)
  for (let n = 0; n < 4500; n++) log(o, `p/${n}.jsonl`, [row(`m${n}`, 0, { w: 1, cwd: '/p/' + '界'.repeat(200), model: '界'.repeat(200) })])
  if (outcome === 'failure') o.fails = (event, input) => event === 'fs.write' && String(input.path).endsWith('audit-2.jsonl')
  const held = gate()
  if (outcome === 'stop') o.holdWrite = held.wait
  const pending = report($)
  if (outcome === 'stop') { await held.reached; await command($); held.open() }
  const text = await pending
  if (outcome === 'success') {
    expect(seenOf(o, 'fs.write').length).toBeGreaterThan(1)
    expect(text).toContain('audit-2.jsonl')
    expect(text).toContain('in the first line of each')
    // and each part still has its lines, the last one too
    for (const { path } of seenOf(o, 'fs.write')) expect(o.w.files.get(String(path))).toContain('"part":')
  } else if (outcome === 'failure') {
    expect(text).toContain(NOT_WRITTEN)
    expect(seenOf(o, 'fs.write')).toHaveLength(2)
    expect(text).not.toContain('MARK')
  } else {
    expect(text).toBe(TEXTS.STOPPED)
    expect(seenOf(o, 'fs.write')).toHaveLength(1)
    expect(reminderWrites(o)).toEqual([])
  }
})

test('parts left from an earlier audit are emptied, and cleanup failures are passed over', async ($, on) => {
  const o = await optimize($, on)
  log(o, 'p/s.jsonl', [row('a', 0, { w: 1 })])
  for (const name of ['audit-2.jsonl', 'audit-3.jsonl', 'audit-4.jsonl', 'audit-x.jsonl']) o.files.set(`${DATA}/${name}`, { bytes: bytesOf(name === 'audit-4.jsonl' ? '' : 'old'), mtimeMs: NOW })
  o.fails = (event, input) => event === 'fs.write' && String(input.path).endsWith('audit-2.jsonl')
  expect(await report($)).toContain(`"${FILE}" has the audit`)
  expect(o.w.files.get(`${DATA}/audit-3.jsonl`)).toBe('')
  expect(seenOf(o, 'fs.write').map(input => input.path)).toEqual([FILE, `${DATA}/audit-2.jsonl`, `${DATA}/audit-3.jsonl`])
})

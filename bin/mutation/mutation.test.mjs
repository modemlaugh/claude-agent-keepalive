// tests of the mutation tool itself: node --test bin/mutation/mutation.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  changedLines,
  classify,
  failingTests,
  fileTimes,
  parseOnly,
  partOf,
  partsFor,
  select,
  shardOf,
  shardsFor,
  stagesFor,
  summaryOf,
} from './lib.mjs'
import { applyMutant, mutantsOf } from './mutants.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const mutated = source => mutantsOf({ 'hooks/a.ts': source }).map(m => applyMutant(source, m))
const changesOf = source => mutantsOf({ 'hooks/a.ts': source }).map(m => m.change)

function pluginSources() {
  const hooks = join(ROOT, 'agent-keepalive', 'hooks')
  const sources = {}
  for (const file of readdirSync(hooks, { recursive: true })) {
    if (file.endsWith('.ts')) sources[`hooks/${file}`] = readFileSync(join(hooks, file), 'utf8')
  }
  return sources
}

describe('mutants', () => {
  test('a comparison, a sum and a logical operator', () => {
    assert.deepEqual(mutated('x = a < b\n').filter(s => s !== ';\n'), ['x = a <= b\n'])
    assert.ok(mutated('x = a + b\n').includes('x = a - b\n'))
    assert.ok(mutated('x = a && b\n').includes('x = a || b\n'))
    assert.ok(mutated('x = a === b\n').includes('x = a !== b\n'))
    assert.ok(mutated('x -= b\n').includes('x += b\n'))
  })
  test('a fallback is dropped', () => {
    assert.ok(mutated('x = a ?? b ?? c\n').includes('x = a ?? b\n'))
  })
  test('a negation, a boolean, a number and a string', () => {
    assert.ok(mutated('x = !a\n').includes('x = a\n'))
    assert.ok(mutated('x = true\n').includes('x = false\n'))
    assert.ok(mutated('x = 30_000\n').includes('x = 30001\n'))
    assert.ok(mutated("x = 'word'\n").includes("x = ''\n"))
    assert.ok(mutated("x = ''\n").includes("x = 'mutated'\n"))
    assert.ok(mutated('x = `a ${b} c`\n').includes("x = ''\n"))
  })
  test('the condition of an if, a choice and a loop', () => {
    const out = mutated('if (a) b()\n')
    assert.ok(out.includes('if (true) b()\n'))
    assert.ok(out.includes('if (false) b()\n'))
    assert.ok(mutated('x = a ? b : c\n').includes('x = false ? b : c\n'))
    assert.ok(mutated('while (a) b()\n').includes('while (false) b()\n'))
    assert.ok(!mutated('while (a) b()\n').includes('while (true) b()\n'))
  })
  test('a statement is removed', () => {
    assert.ok(mutated('if (a) return\nb()\n').includes('if (a) ;\nb()\n'))
    // the `;` left behind keeps the lines around it apart
    assert.ok(mutated('x = a\nb();\n;[1].map(c)\n').includes('x = a\n;\n;[1].map(c)\n'))
  })
  test('min and max, some and every', () => {
    assert.ok(mutated('x = Math.min(a, b)\n').includes('x = Math.max(a, b)\n'))
    assert.ok(mutated('x = a.some(b)\n').includes('x = a.every(b)\n'))
  })
  test('nothing in types, imports or property names', () => {
    assert.deepEqual(changesOf("import { a } from 'b'\nexport type { c } from 'd'\n"), [])
    assert.deepEqual(changesOf("type A = 'x' | 1 | true\ninterface B { c: 'd' }\ndeclare const e: 'f'\n"), [])
    assert.deepEqual(changesOf("let a: 'x' | 2\n"), [])
    assert.deepEqual(changesOf("x = { 'a b': c as 'd' }\n").filter(c => !c.endsWith('removed')), [])
  })
  test('a template under a tag is left alone, what is in it is not', () => {
    assert.deepEqual(changesOf('x = String.raw`a`\n'), ['`x = String.raw`a`` removed'])
    const out = mutated('x = tag`a${1}b`\n')
    assert.deepEqual(out.filter(s => s !== ';\n'), ['x = tag`a${2}b`\n'])
  })
  test('a number that a dot follows gets parentheses', () => {
    for (const source of ['5..toString()\n', '1.0.toFixed()\n']) {
      for (const out of mutated(source)) assert.doesNotThrow(() => stripTypeScriptTypes(out), out)
    }
    assert.ok(mutated('5..toString()\n').includes('(6).toString()\n'))
    assert.ok(mutated('1.0.toFixed()\n').includes('(2).toFixed()\n'))
    // no parentheses where none are needed: `a(1)` is not `a((2))`
    assert.ok(mutated('a(1)\n').includes('a(2)\n'))
  })
  test('the line and the last line of a change', () => {
    const [m] = mutantsOf({ 'hooks/a.ts': "// é😀\nconst é = 'ü😀'\n" })
    assert.deepEqual([m.file, m.line, m.endLine, m.change], ['hooks/a.ts', 2, 2, "`'ü😀'` to `''`"])
    const removed = mutantsOf({ 'hooks/a.ts': 'f(a,\n  b)\n' }).find(x => x.change.endsWith('removed'))
    assert.deepEqual([removed.line, removed.endLine], [1, 2])
  })
  test('a long text is cut around the change, so both sides differ', () => {
    const path = 'aaaa.bbbb.cccc.dddd.eeee.ffff.gggg.hhhh.iiii.jjjj.kkkk.llll.mmmm.nnnn'
    const changed = source => changesOf(source).filter(c => !c.endsWith('removed'))
    const [less] = changed(`x = ${path} < limit\n`)
    // 25 characters of what both have in common: here the end of the path and ` <`
    const end = path.slice(-23)
    assert.equal(less, `\`...${end} < limit\` to \`...${end} <= limit\``)
    const [first] = changed(`x = a < ${path}\n`)
    assert.equal(first, '`a < aaaa.bbbb.cccc.dddd.eeee...` to `a <= aaaa.bbbb.cccc.dddd.eeee...`')
    // a very long changed part is cut in its middle
    const condition = changed(`if (${path}.${path}) b()\n`).find(c => c.endsWith('to `true`'))
    assert.equal(condition, `\`${path.slice(0, 45)}...${path.slice(-25)}\` to \`true\``)
  })
  test('a choice as the whole condition of an if, however long: no two rows are the same', () => {
    const long = "a.kind.startsWith('session-') && a.count + b.extra > b.limit && a.kind !== 'session-end'"
    const rows = mutantsOf({ 'hooks/a.ts': `if (${long} ? x : y) b()\n` }).map(m => `${m.line}:${m.column} ${m.change}`)
    assert.ok(rows.length > 10)
    assert.equal(new Set(rows).size, rows.length)
  })
  test('the column of a change, from 1', () => {
    const zeros = mutantsOf({ 'hooks/a.ts': '// a\n  f(0, 0)\n' }).filter(m => m.text === '1')
    assert.deepEqual(zeros.map(m => [m.line, m.column]), [[2, 5], [2, 8]])
  })
  test('in the table of the plugin, each row says what changed, and no two are the same', () => {
    const mutants = mutantsOf(pluginSources())
    const rows = []
    // one table for each file: the table of the whole code may be cut short
    for (const file of new Set(mutants.map(m => m.file))) {
      const mine = mutants.filter(m => m.file === file)
      const { markdown } = summaryOf({ title: 'T', mutants: mine, results: [], finished: 0, shards: 0, errors: [] })
      rows.push(...markdown.split('\n').filter(row => /^\| hooks\/\S+ \| \d+:\d+ \|/.test(row)))
    }
    assert.equal(rows.length, mutants.length)
    const alike = rows.filter(row => {
      const [, before, after] = /<code>(.*)<\/code> to <code>(.*)<\/code>/.exec(row) ?? []
      return before !== undefined && before === after
    })
    assert.deepEqual(alike, [])
    assert.deepEqual(rows.filter((row, i) => rows.indexOf(row) !== i), [])
  })
  test('every mutant of the plugin still parses', () => {
    const sources = pluginSources()
    const mutants = mutantsOf(sources)
    assert.ok(mutants.length > 500)
    for (const m of mutants) {
      const out = applyMutant(sources[m.file], m)
      assert.notEqual(out, sources[m.file])
      assert.doesNotThrow(() => stripTypeScriptTypes(out), `${m.file}:${m.line} ${m.change}`)
    }
    assert.equal(new Set(mutants.map(m => m.id)).size, mutants.length)
  })
})

const DIFF = `diff --git a/agent-keepalive/hooks/core/a.ts b/agent-keepalive/hooks/core/a.ts
--- a/agent-keepalive/hooks/core/a.ts
+++ b/agent-keepalive/hooks/core/a.ts
@@ -3 +3,2 @@ export function f() {
-old
+new
+++ not a header
@@ -10,2 +11,0 @@
-gone
-gone
diff --git a/agent-keepalive/hooks/b.ts b/agent-keepalive/hooks/b.ts
--- a/agent-keepalive/hooks/b.ts
+++ /dev/null
@@ -1,4 +0,0 @@
-x
`

describe('which mutants', () => {
  const m = (file, line, endLine = line) => ({ file, line, endLine })
  const all = [m('hooks/core/a.ts', 2), m('hooks/core/a.ts', 3), m('hooks/core/a.ts', 1, 4), m('hooks/core/a.ts', 11), m('hooks/b.ts', 1)]

  test('the changed lines of a diff', () => {
    assert.deepEqual(changedLines(DIFF, 'agent-keepalive/'), { 'hooks/core/a.ts': [3, 4] })
  })
  test('a mutant is in when one of its lines changed', () => {
    assert.deepEqual(select(all, changedLines(DIFF, 'agent-keepalive/')), [all[1], all[2]])
  })
  test('the files and lines named by hand', () => {
    assert.deepEqual(parseOnly('hooks/core/a.ts:2-3 hooks/b.ts', all), {
      'hooks/core/a.ts': [2, 3],
      'hooks/b.ts': null,
    })
    assert.deepEqual(select(all, parseOnly('hooks/core/a.ts:11', all)), [all[3]])
    assert.throws(() => parseOnly('hooks/none.ts', all), /no change/)
    assert.throws(() => parseOnly('hooks/b.ts:x', all), /cannot read/)
  })
})

describe('the verdict of a test run', () => {
  test('the failing tests by file and name', () => {
    const output = 'tests/a.test.ts:\n(pass) one [1.00ms]\n(fail) two > three [2.00s]\n  Error: no\n\ntests/b.test.ts:\n(fail) the file did not load\n'
    assert.deepEqual(failingTests(output), ['tests/a.test.ts: two > three', 'tests/b.test.ts: the file did not load'])
  })
  const run = (code, output, killed = false) => classify({ code, output, killed })
  const summary = (pass, fail) => `\n ${pass} pass\n ${fail} fail\nRan ${pass + fail} tests across 2 files. [0.14s]\n`
  const fail = why => `(fail) a test [1.00ms]\n  ${why}\n`

  test('all tests pass', () => assert.equal(run(0, summary(3, 0)), 'passed'))
  test('a test fails', () => assert.equal(run(1, fail('AssertionError: no') + summary(2, 1)), 'caught'))
  test('the run passes the time limit', () => assert.equal(run(null, '', true), 'timeout'))
  test('each failing test passed its own time limit', () => {
    assert.equal(run(1, fail('Error: timed out after 5000 ms') + summary(2, 1)), 'timeout')
  })
  test('one test fails and one passes its time limit', () => {
    assert.equal(run(1, fail('AssertionError: no') + fail('Error: timed out after 5000 ms') + summary(1, 2)), 'caught')
  })
  test('the runner ends with no count', () => assert.equal(run(1, 'no hooks module'), 'broken'))
  test('no test ran', () => assert.equal(run(0, summary(0, 0)), 'broken'))
  test('a failing run that counts no failure', () => assert.equal(run(1, summary(3, 0)), 'broken'))
  test('the count is the last one: a test may print lines like it', () => {
    const printed = ' 7 fail\n 9 pass\n'
    assert.equal(run(1, printed + fail('Error: timed out after 5000 ms') + summary(16, 1)), 'timeout')
  })
})

const TESTS = [
  'core-a.test.ts', 'core-slow.test.ts', 'engine-a.test.ts', 'optimize-core-a.test.ts',
  'optimize-engine-a.test.ts', 'reminder-core-a.test.ts', 'reminder-engine-a.test.ts', 'switch-core-a.test.ts',
]

describe('which tests first', () => {
  const times = { 'core-slow.test.ts': 9000, 'core-a.test.ts': 100 }
  const quick = TESTS.filter(t => t !== 'core-slow.test.ts')
  const first = file => stagesFor(file, TESTS, times)[0]

  test('the quick tests of the file, then all quick tests, then the slow ones', () => {
    assert.deepEqual(stagesFor('hooks/core/index.ts', TESTS, times), [['core-a.test.ts'], quick, ['core-slow.test.ts']])
  })
  test('the last two stages are the same for every file, so a job runs them without a change once', () => {
    const [, ...index] = stagesFor('hooks/core/index.ts', TESTS, times)
    const [, ...register] = stagesFor('hooks/register.ts', TESTS, times)
    assert.deepEqual(index, register)
  })
  test('no stage runs the same tests again', () => {
    assert.deepEqual(stagesFor('hooks/core/a.ts', ['a-core-a.test.ts'], {}), [['a-core-a.test.ts']])
  })
  test('each file of the plugin', () => {
    assert.deepEqual(first('hooks/core/optimize.ts'), ['optimize-core-a.test.ts'])
    assert.deepEqual(first('hooks/core/reminder.ts'), ['reminder-core-a.test.ts'])
    assert.deepEqual(first('hooks/register.ts'), ['engine-a.test.ts'])
    assert.deepEqual(first('hooks/optimize.ts'), ['optimize-engine-a.test.ts'])
    assert.deepEqual(first('hooks/reminder.ts'), ['reminder-engine-a.test.ts'])
  })
  test('the area of a file is the last word of its name', () => {
    assert.deepEqual(first('hooks/core/session-switch.ts'), ['switch-core-a.test.ts'])
  })
  test('a file with no tests of its own runs all quick tests first', () => {
    assert.deepEqual(stagesFor('hooks/core/new.ts', TESTS, times), [quick, ['core-slow.test.ts']])
  })
  test('the time of each test file in a run', () => {
    const output = 'tests/a.test.ts:\n(pass) one [1.50ms]\n(pass) two [2.00s]\n\ntests/b.test.ts:\n(pass) three [0.50ms]\n'
    assert.deepEqual(fileTimes(output), { 'a.test.ts': 2001.5, 'b.test.ts': 0.5 })
  })
})

describe('parts and jobs', () => {
  const list = Array.from({ length: 10 }, (_, i) => i)

  // a run of all tests takes 60 s, so 120 s on a machine half as quick: 6 fit in
  // 720 s, and one of the 6 is left for the runs without a change
  test('a job gets the changes that fit its budget when each needs all the tests', () => {
    assert.equal(shardsFor(5, 60_000, 720), 1)
    assert.equal(shardsFor(6, 60_000, 720), 2)
    assert.equal(shardsFor(59, 59_800, 720), 12)
    assert.equal(shardsFor(29, 60_000, 3600), 1)
    // a run of all tests that passes the budget still gets one change a job
    assert.equal(shardsFor(3, 500_000, 720), 3)
  })
  // with the job that plans and the one that reports, a run has at most 20
  test('no job for no change, never more than 18 that test', () => {
    assert.equal(shardsFor(0, 0, 720), 0)
    assert.equal(shardsFor(1, 0, 720), 1)
    assert.equal(shardsFor(100000, 60_000, 720), 18)
  })
  test('a whole run that does not fit is cut into parts', () => {
    assert.equal(partsFor(100, 10, 3000), 1)
    assert.equal(partsFor(6001, 10, 3000), 2)
    assert.equal(partsFor(5401, 10, 3000), 2)
  })
  test('the parts and the jobs hold each mutant once', () => {
    assert.deepEqual([1, 2, 3].flatMap(p => partOf(list, p, 3)), list)
    assert.deepEqual([1, 2, 3].flatMap(s => shardOf(list, s, 3)).sort((a, b) => a - b), list)
    assert.throws(() => partOf(list, 4, 3), /part 4/)
    assert.throws(() => partOf(list, 0, 3), /part 0/)
  })
})

describe('the summary', () => {
  const mutants = [
    { id: 1, file: 'hooks/a.ts', line: 1, column: 5, change: '`a|b` to `c`' },
    { id: 2, file: 'hooks/a.ts', line: 2, column: 3, change: '`d` removed' },
    { id: 3, file: 'hooks/a.ts', line: 3, column: 1, change: 'x' },
    { id: 4, file: 'hooks/a.ts', line: 4, column: 1, change: 'y' },
  ]
  const results = [{ id: 1, result: 'caught' }, { id: 2, result: 'survived' }, { id: 3, result: 'timeout' }, { id: 4, result: 'not run' }]
  const of = extra => summaryOf({ title: 'T', mutants, results, finished: 2, shards: 2, errors: [], ...extra })

  test('counts for each file, and each change with its line and column', () => {
    const { markdown, failures } = of()
    assert.deepEqual(failures, [])
    assert.match(markdown, /\| File \| Caught \| Survived \| Timed out \| Not run \|/)
    assert.match(markdown, /\| hooks\/a\.ts \| 1 \| 1 \| 1 \| 1 \|/)
    assert.match(markdown, /\| File \| Line \| Change \| Result \|/)
    assert.match(markdown, /\| hooks\/a\.ts \| 1:5 \| <code>a&#124;b<\/code> to <code>c<\/code> \| caught \|/)
    assert.match(markdown, /\| hooks\/a\.ts \| 2:3 \| <code>d<\/code> removed \| survived \|/)
    assert.ok(markdown.indexOf('survived |') < markdown.indexOf('caught |'))
  })
  test('survivors do not fail the run', () => {
    assert.deepEqual(of({ results: mutants.map(m => ({ id: m.id, result: 'survived' })) }).failures, [])
  })
  test('a job with no end, a tool error, or nothing tested fails the run', () => {
    assert.match(of({ finished: 1 }).failures[0], /1 of 2 jobs/)
    assert.match(of({ errors: ['the runner broke'] }).failures[0], /the runner broke/)
    assert.match(of({ results: [] }).failures[0], /no change was tested/)
  })
  test('a change with no result counts as not run', () => {
    assert.match(of({ results: results.slice(0, 2) }).markdown, /\| hooks\/a\.ts \| 1 \| 1 \| 0 \| 2 \|/)
  })
  test('no change to test is no failure', () => {
    const { markdown, failures } = summaryOf({ title: 'T', mutants: [], results: [], finished: 0, shards: 0, errors: [] })
    assert.deepEqual(failures, [])
    assert.match(markdown, /No change to test/)
  })
  test('a long list is cut, and the summary says so', () => {
    const many = Array.from({ length: 20000 }, (_, i) => ({ id: i, file: 'hooks/a.ts', line: i, column: 1, change: 'x'.repeat(60) }))
    const { markdown } = summaryOf({ title: 'T', mutants: many, results: many.map(m => ({ id: m.id, result: 'caught' })), finished: 1, shards: 1, errors: [] })
    assert.ok(Buffer.byteLength(markdown) < 1024 * 1024)
    assert.match(markdown, /rows? left out/)
  })
})

describe('the workflow', () => {
  const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'mutation.yml'), 'utf8')

  // the tool uses an unstable part of `typescript`, and its tests run in `plan`
  test('a change of the tool, its workflow or the lock file starts a run too', () => {
    const on = workflow.slice(workflow.indexOf('  pull_request:'), workflow.indexOf('  workflow_dispatch:'))
    for (const path of ['agent-keepalive/hooks/**', 'bin/mutation/**', '.github/workflows/mutation.yml', 'package-lock.json']) {
      assert.ok(on.includes(`"${path}"`), path)
    }
  })

  test('a run that ends before the plan says so in its summary', () => {
    const steps = workflow.slice(workflow.indexOf('  plan:'), workflow.indexOf('  test:')).split('      - name: ')
    const step = steps.find(one => one.includes('GITHUB_STEP_SUMMARY'))
    assert.match(step, /^        if: failure\(\) && steps\.plan\.outcome == 'skipped'$/m)
    assert.ok(steps.indexOf(step) > steps.findIndex(one => one.includes('id: plan')))
  })

  test('a job of a pull request has 720 s of work and 17 minutes, and the plan sizes by it', () => {
    assert.match(workflow, /^  BUDGET: \$\{\{ github\.event_name == 'pull_request' && 720 \|\| 3120 \}\}$/m)
    assert.match(workflow, /timeout-minutes: \$\{\{ github\.event_name == 'pull_request' && 17 \|\| 60 \}\}/)
    assert.equal(workflow.match(/cli\.mjs plan .*--budget "\$BUDGET"/g).length, 2)
    assert.match(workflow, /--out "results-\$SHARD\.jsonl" --budget "\$BUDGET"/)
  })
})

// the whole tool on a small plugin, with a stand-in for Claude Code's test runner
describe('a run from end to end', () => {
  const CLI = join(ROOT, 'bin', 'mutation', 'cli.mjs')
  const SOURCE = 'export const held = () => 1 < 2\nexport const gap = () => 3 < 4\nexport const loop = () => 5 < 6\n'
  // fails when the first line changed, never ends when the third did
  const RUNNER = `#!/usr/bin/env node
const fs = require('fs')
const dir = process.argv[4]
const source = fs.readFileSync(dir + '/hooks/core/a.ts', 'utf8')
// stops without a count, as a runner that the machine stopped: STOP_TIMES times,
// when the source holds STOP_AT
if (process.env.STOP_AT && source.includes(process.env.STOP_AT)) {
  fs.appendFileSync(process.env.STOPS, 'x')
  if (fs.readFileSync(process.env.STOPS, 'utf8').length <= Number(process.env.STOP_TIMES)) {
    console.log('Killed')
    process.exit(137)
  }
}
if (process.env.RUNNER_BROKEN) { console.log('no hooks module'); process.exit(1) }
// a test fails on the code as it is, and much is printed after its name
if (process.env.RUNNER_FAILS) {
  console.log('tests/a-core-a.test.ts:\\n(fail) wiring > holds [1.00ms]\\n' + '  at x\\n'.repeat(30) + '\\n 0 pass\\n 1 fail')
  process.exit(1)
}
if (source.includes('5 <= 6')) setInterval(() => {}, 1000)
else {
  const bad = !source.includes('1 < 2')
  for (const file of fs.readdirSync(dir + '/tests')) console.log('tests/' + file + ':\\n(' + (bad ? 'fail' : 'pass') + ') t [1.00ms]')
  console.log('\\n ' + (bad ? 0 : 1) + ' pass\\n ' + (bad ? 1 : 0) + ' fail')
  process.exit(bad ? 1 : 0)
}
`

  function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), 'mutation-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'agent-keepalive', 'hooks', 'core'), { recursive: true })
    mkdirSync(join(dir, 'agent-keepalive', 'tests'))
    writeFileSync(join(dir, 'agent-keepalive', 'hooks', 'core', 'a.ts'), SOURCE)
    writeFileSync(join(dir, 'agent-keepalive', 'tests', 'a-core-a.test.ts'), '')
    writeFileSync(join(dir, 'runner'), RUNNER)
    chmodSync(join(dir, 'runner'), 0o755)
    const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args, '--root', dir, '--claude', join(dir, 'runner')], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: join(dir, 'summary.md'), GITHUB_OUTPUT: join(dir, 'output'), ...env },
    })
    return { dir, cli }
  }

  test('plan, run and report: caught, survived and timed out', t => {
    const { dir, cli } = fixture(t)
    const planned = cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts'])
    assert.equal(planned.status, 0, planned.stdout + planned.stderr)
    assert.match(readFileSync(join(dir, 'output'), 'utf8'), /^shards=\[1\]\ncount=\d+$/m)
    mkdirSync(join(dir, 'results'))
    const ran = cli(['run', '--plan', join(dir, 'plan.json'), '--shard', '1', '--out', join(dir, 'results', '1.jsonl'), '--min-limit', '2'])
    assert.equal(ran.status, 0, ran.stdout + ran.stderr)
    const reported = cli(['report', '--plan', join(dir, 'plan.json'), '--results', join(dir, 'results')])
    assert.equal(reported.status, 0, reported.stdout + reported.stderr)
    const summary = readFileSync(join(dir, 'summary.md'), 'utf8')
    assert.match(summary, /\| 1:29 \| <code>1 &lt; 2<\/code> to <code>1 &lt;= 2<\/code> \| caught \|/)
    assert.match(summary, /\| 2:28 \| <code>3 &lt; 4<\/code> to <code>3 &lt;= 4<\/code> \| survived \|/)
    assert.match(summary, /\| 3:29 \| <code>5 &lt; 6<\/code> to <code>5 &lt;= 6<\/code> \| timed out \|/)
    // the log of the job names the place in the same way
    assert.match(ran.stdout, /^survived\t\d+ ms\thooks\/core\/a\.ts:2:28\t`3 < 4` to `3 <= 4`$/m)
    // the log holds the same table: the summary cannot be read from the command line
    assert.ok(reported.stdout.includes(summary))
    // the work copies never touch the plugin
    assert.equal(readFileSync(join(dir, 'agent-keepalive', 'hooks', 'core', 'a.ts'), 'utf8'), SOURCE)
  })

  test('the folder of an output file is made when it is missing', t => {
    const { dir, cli } = fixture(t)
    const planned = cli(['plan', '--out', join(dir, 'tmp', 'plan.json'), '--only', 'hooks/core/a.ts'])
    assert.equal(planned.status, 0, planned.stdout + planned.stderr)
  })

  // a stand-in for the clock and the runner: all tests pass, and each run of the
  // runner moves the clock by RUN_MS. so every change needs all the tests
  function timed(t) {
    const { dir, cli } = fixture(t)
    const lines = Array.from({ length: 4 }, (_, i) => `export const n${i} = () => 1 < 2\n`)
    writeFileSync(join(dir, 'agent-keepalive', 'hooks', 'core', 'a.ts'), lines.join(''))
    writeFileSync(join(dir, 'runner'), `#!/bin/bash
echo "$RUN_MS" >> "$CLOCK"
printf 'tests/a-core-a.test.ts:\\n(pass) t [1.00ms]\\n\\n 1 pass\\n 0 fail\\n'
`)
    writeFileSync(join(dir, 'clock.mjs'), `import { existsSync, readFileSync } from 'node:fs'
const file = process.env.CLOCK
Date.now = () => (existsSync(file) ? readFileSync(file, 'utf8').split('\\n').reduce((sum, ms) => sum + Number(ms), 0) : 0)
`)
    const clocked = (ms, args) => {
      rmSync(join(dir, 'clock'), { force: true })
      return cli(args, { RUN_MS: String(ms), CLOCK: join(dir, 'clock'), NODE_OPTIONS: `--import ${pathToFileURL(join(dir, 'clock.mjs'))}` })
    }
    return { dir, clocked }
  }
  const jobsOf = dir => JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8')).shards

  test('a job ends in its budget on a machine half as quick, though each change needs all tests', t => {
    const { dir, clocked } = timed(t)
    const plan = ['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts']
    assert.equal(clocked(59_800, [...plan, '--budget', '3600']).status, 0)
    assert.equal(jobsOf(dir), 1)
    // the budget of a job is 720 s when none is given
    const planned = clocked(59_800, plan)
    assert.equal(planned.status, 0, planned.stdout + planned.stderr)
    assert.equal(jobsOf(dir), 3)
    for (let shard = 1; shard <= jobsOf(dir); shard++) {
      const ran = clocked(119_600, ['run', '--plan', join(dir, 'plan.json'), '--shard', `${shard}`, '--out', join(dir, 'results', `${shard}.jsonl`)])
      assert.equal(ran.status, 0, ran.stdout + ran.stderr)
    }
    const reported = clocked(0, ['report', '--plan', join(dir, 'plan.json'), '--results', join(dir, 'results')])
    assert.match(reported.stdout, /^\| all \| 0 \| 12 \| 0 \| 0 \|$/m)
  })

  test('a runner that stops without a count runs the change again first', t => {
    const { dir, cli } = fixture(t)
    const results = (line, stopAt, times) => {
      cli(['plan', '--out', join(dir, 'plan.json'), '--only', `hooks/core/a.ts:${line}`])
      rmSync(join(dir, 'stops'), { force: true })
      const env = { STOP_AT: stopAt, STOP_TIMES: `${times}`, STOPS: join(dir, 'stops') }
      const ran = cli(['run', '--plan', join(dir, 'plan.json'), '--shard', '1', '--out', join(dir, '1.jsonl'), '--min-limit', '2'], env)
      assert.equal(ran.status, 0, ran.stdout + ran.stderr)
      assert.match(ran.stdout, new RegExp(`without a count.*a\\.ts:${line}:`))
      return ran.stdout.split('\n').filter(row => row.includes(`\`${stopAt}\``)).map(row => row.split('\t')[0])
    }
    // the second run has a verdict, and that is the verdict
    assert.deepEqual(results(2, '3 <= 4', 1), ['survived'])
    assert.deepEqual(results(3, '5 <= 6', 1), ['timeout'])
    // it stops again, and the copy without the change passes: the change did it
    assert.deepEqual(results(2, '3 <= 4', 2), ['caught'])
  })

  test('--jobs gives a plan at most so many jobs', t => {
    const { dir, clocked } = timed(t)
    const plan = ['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts', '--jobs']
    for (const [most, jobs] of [['1', 1], ['9', 3]]) {
      const planned = clocked(59_800, [...plan, most])
      assert.equal(planned.status, 0, planned.stdout + planned.stderr)
      assert.equal(jobsOf(dir), jobs)
    }
    const none = clocked(59_800, [...plan, '0'])
    assert.equal(none.status, 1)
    assert.match(none.stderr, /--jobs/)
  })

  test('a broken base fails the plan', t => {
    const { dir, cli } = fixture(t)
    const planned = cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts'], { RUNNER_BROKEN: '1' })
    assert.equal(planned.status, 1)
    assert.match(planned.stderr, /without a change/)
  })

  const summaryIn = dir => readFileSync(join(dir, 'summary.md'), 'utf8')

  test('a run whose tests fail without a change ends with its table and the failing tests', t => {
    const { dir, cli } = fixture(t)
    const planned = cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts:1'], { RUNNER_FAILS: '1' })
    assert.equal(planned.status, 1)
    assert.match(planned.stderr, /without a change.*\ntests\/a-core-a\.test\.ts: wiring > holds$/m)
    assert.doesNotMatch(planned.stderr, /at x/)
    const summary = summaryIn(dir)
    assert.match(summary, /^## Mutation run over hooks\/core\/a\.ts:1$/m)
    assert.match(summary, /\*\*This run failed\.\*\*/)
    assert.match(summary, /without a change/)
    assert.match(summary, /tests\/a-core-a\.test\.ts: wiring &gt; holds/)
    assert.match(summary, /^\| all \| 0 \| 0 \| 0 \| 3 \|$/m)
  })

  test('when no test is named, the log keeps the last lines of the output', t => {
    const { dir, cli } = fixture(t)
    const planned = cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts'], { RUNNER_BROKEN: '1' })
    assert.match(planned.stderr, /without a change.*\nno hooks module/)
    assert.match(summaryIn(dir), /without a change/)
  })

  test('each other reason why the plan fails is one line in the summary', t => {
    const { dir, cli } = fixture(t)
    for (const [args, reason] of [[['--only', 'hooks/none.ts'], /no change in/], [['--part', '9'], /there is no part 9/]]) {
      rmSync(join(dir, 'summary.md'), { force: true })
      assert.equal(cli(['plan', '--out', join(dir, 'plan.json'), ...args]).status, 1)
      const summary = summaryIn(dir)
      assert.match(summary, reason)
      assert.equal(summary.split('\n').filter(row => row.startsWith('- ')).length, 1)
      assert.doesNotMatch(summary, /No change to test|\| File/)
    }
  })

  test('a job whose tests fail without a change tells the report why', t => {
    const { dir, cli } = fixture(t)
    cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts'])
    const ran = cli(['run', '--plan', join(dir, 'plan.json'), '--shard', '1', '--out', join(dir, 'results', '1.jsonl')], { RUNNER_FAILS: '1' })
    assert.equal(ran.status, 1)
    assert.match(ran.stderr, /tests\/a-core-a\.test\.ts: wiring > holds/)
    const reported = cli(['report', '--plan', join(dir, 'plan.json'), '--results', join(dir, 'results')])
    assert.equal(reported.status, 1)
    assert.match(summaryIn(dir), /without a change/)
    assert.match(summaryIn(dir), /tests\/a-core-a\.test\.ts: wiring &gt; holds/)
  })

  test('a job with no time left says not run, and the run fails', t => {
    const { dir, cli } = fixture(t)
    cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts'])
    mkdirSync(join(dir, 'results'))
    cli(['run', '--plan', join(dir, 'plan.json'), '--shard', '1', '--out', join(dir, 'results', '1.jsonl'), '--budget', '0'])
    const reported = cli(['report', '--plan', join(dir, 'plan.json'), '--results', join(dir, 'results')])
    assert.equal(reported.status, 1)
    assert.match(readFileSync(join(dir, 'summary.md'), 'utf8'), /no change was tested/)
  })

  test('a job that left no result fails the report', t => {
    const { dir, cli } = fixture(t)
    cli(['plan', '--out', join(dir, 'plan.json'), '--only', 'hooks/core/a.ts'])
    mkdirSync(join(dir, 'results'))
    const reported = cli(['report', '--plan', join(dir, 'plan.json'), '--results', join(dir, 'results')])
    assert.equal(reported.status, 1)
    assert.match(readFileSync(join(dir, 'summary.md'), 'utf8'), /0 of 1 jobs/)
  })

  test('the changed lines of a commit', t => {
    const { dir, cli } = fixture(t)
    const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args])
    git('init', '-q')
    git('add', 'agent-keepalive')
    git('commit', '-qm', 'a')
    writeFileSync(join(dir, 'agent-keepalive', 'hooks', 'core', 'a.ts'), SOURCE.replace('3 < 4', '3 < 40'))
    git('commit', '-qam', 'b')
    const planned = cli(['plan', '--out', join(dir, 'plan.json'), '--base', 'HEAD^'])
    assert.equal(planned.status, 0, planned.stdout + planned.stderr)
    const { mutants } = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'))
    assert.ok(mutants.length > 0)
    assert.ok(mutants.every(m => m.line === 2))
  })
})

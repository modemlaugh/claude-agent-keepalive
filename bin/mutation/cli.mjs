// mutation testing of agent-keepalive/hooks. three steps, one job or more each:
//   plan    picks the changes, checks the tests pass without one, sizes the run
//   run     tests one job's share of the changes, one result line for each
//   report  writes the summary, and fails when the run could not test
// a plan that fails writes the summary itself: no other step runs after it
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  changedLines,
  classify,
  failingTests,
  fileTimes,
  MAX_JOBS,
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

const PLUGIN = 'agent-keepalive'
// the mean time of one change on a standard runner, over a large run: 4 s in the
// core, more in the wiring. it sizes the parts
const SECONDS_EACH = 12
// what one job of a run over the whole code is filled with, of its hour
const SECONDS_PER_WHOLE_JOB = 2400

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string', default: join(dirname(fileURLToPath(import.meta.url)), '..', '..') },
    claude: { type: 'string' },
    base: { type: 'string' },
    only: { type: 'string', default: '' },
    part: { type: 'string', default: '1' },
    out: { type: 'string' },
    // at most so many jobs: 1 for a run by hand on one machine
    jobs: { type: 'string', default: `${MAX_JOBS}` },
    plan: { type: 'string' },
    shard: { type: 'string' },
    results: { type: 'string' },
    // seconds of a job: `run` starts no change after them, and `plan` sizes by them
    budget: { type: 'string', default: '720' },
    'min-limit': { type: 'string', default: '30' },
  },
})
const root = resolve(values.root)
const plugin = join(root, PLUGIN)
const claude = resolve(values.claude ?? join(root, 'node_modules', '.bin', 'claude'))

// what the summary of a plan that fails lists: the changes it had picked
let picked = { title: 'Mutation run', mutants: [] }

// the most failing tests that a summary names
const NAMED = 50

const toSummary = markdown => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
}

const testFiles = () => readdirSync(join(plugin, 'tests')).filter(f => /\.test\.tsx?$/.test(f)).sort()

// ---------------------------------------------------------------------------
// one run of the tests

const running = new Set()
const stop = child => {
  // the runner starts a process for each test file: end them all
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // already gone
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const child of running) stop(child)
    process.exit(1)
  })
}

function runTests(dir, limitMs) {
  return new Promise(done => {
    const from = Date.now()
    const child = spawn(claude, ['plugin', 'test', dir], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    running.add(child)
    let output = ''
    let killed = false
    // a change can print without end: keep the end, where the counts are
    const read = data => {
      output += data
      if (output.length > 8_000_000) output = output.slice(-4_000_000)
    }
    child.stdout.setEncoding('utf8').on('data', read)
    child.stderr.setEncoding('utf8').on('data', read)
    const timer = setTimeout(() => {
      killed = true
      stop(child)
      child.stdout.destroy()
      child.stderr.destroy()
    }, limitMs)
    const end = code => {
      clearTimeout(timer)
      running.delete(child)
      stop(child)
      done({ code, output, killed, ms: Date.now() - from })
    }
    child.on('error', error => {
      output += `${error}\n`
      end(127)
    })
    child.on('close', end)
  })
}

/** a copy of the plugin that holds only the test files named */
function copyOf(work, name, tests) {
  const dir = join(work, name)
  cpSync(plugin, dir, { recursive: true })
  for (const file of testFiles()) if (!tests.includes(file)) rmSync(join(dir, 'tests', file))
  return dir
}

const tail = output => output.trim().split('\n').slice(-15).join('\n')

// the tests fail on the code as it is. the log names the failing tests, or shows
// the last lines when the output names none
function badBase(verdict, output) {
  const failing = failingTests(output)
  const why = { caught: 'a test fails', timeout: 'they do not end in time', broken: 'the runner gave no count' }[verdict]
  const error = new Error(`the tests do not pass without a change: ${why}\n${failing.length > 0 ? failing.join('\n') : tail(output)}`)
  error.tests = failing.length > NAMED ? [...failing.slice(0, NAMED), `and ${failing.length - NAMED} more failing tests`] : failing
  return error
}

/** what a summary says of an error: its first line, and the failing tests */
const reasonsOf = error => [error.message.split('\n')[0], ...(error.tests ?? [])]

// ---------------------------------------------------------------------------

async function plan(work) {
  const most = Number(values.jobs)
  if (!Number.isInteger(most) || most < 1) throw new Error(`--jobs takes a whole number from 1, not "${values.jobs}"`)
  const sources = {}
  for (const file of readdirSync(join(plugin, 'hooks'), { recursive: true })) {
    if (file.endsWith('.ts')) sources[`hooks/${file}`] = readFileSync(join(plugin, 'hooks', file), 'utf8')
  }
  let mutants = mutantsOf(sources)
  let title = 'Mutation run over the whole code'
  if (values.base !== undefined) {
    const diff = execFileSync(
      'git',
      ['-C', root, 'diff', '-U0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', values.base, 'HEAD', '--', `${PLUGIN}/hooks`],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    )
    mutants = select(mutants, changedLines(diff, `${PLUGIN}/`))
    title = 'Mutation run over the changed lines'
  } else if (values.only.trim() !== '') {
    mutants = select(mutants, parseOnly(values.only, mutants))
    title = `Mutation run over ${values.only.trim()}`
  } else {
    const parts = partsFor(mutants.length, SECONDS_EACH, SECONDS_PER_WHOLE_JOB)
    const part = Number(values.part)
    mutants = partOf(mutants, part, parts)
    const from = mutants[0]
    const to = mutants.at(-1)
    title += `: part ${part} of ${parts}, ${from.file} line ${from.line} to ${to.file} line ${to.line}`
  }

  picked = { title, mutants }
  let times = {}
  let fullMs = 0
  if (mutants.length > 0) {
    const run = await runTests(copyOf(work, 'base', testFiles()), 600_000)
    const verdict = classify(run)
    if (verdict !== 'passed') throw badBase(verdict, run.output)
    times = fileTimes(run.output)
    fullMs = run.ms
  }

  const shards = Math.min(most, shardsFor(mutants.length, fullMs, Number(values.budget)))
  writeFileSync(values.out, JSON.stringify({ title, shards, times, mutants }))
  console.log(`${title}: ${mutants.length} changes in ${shards} jobs`)
  if (process.env.GITHUB_OUTPUT) {
    const list = JSON.stringify(Array.from({ length: shards }, (_, i) => i + 1))
    appendFileSync(process.env.GITHUB_OUTPUT, `shards=${list}\ncount=${mutants.length}\n`)
  }
}

// ---------------------------------------------------------------------------

async function run(work) {
  const from = Date.now()
  const deadline = from + Number(values.budget) * 1000
  const { mutants, shards, times } = JSON.parse(readFileSync(values.plan, 'utf8'))
  const mine = shardOf(mutants, Number(values.shard), shards)
  const tests = testFiles()
  const record = line => appendFileSync(values.out, `${JSON.stringify(line)}\n`)
  writeFileSync(values.out, '')

  // the stages with the same tests share a copy and a time limit
  const stages = new Map()
  const stagesOf = file =>
    stagesFor(file, tests, times).map(list => {
      const key = list.join(' ')
      if (!stages.has(key)) stages.set(key, { name: `stage${stages.size}`, tests: list })
      return stages.get(key)
    })
  const queue = mine.map(m => ({ m, stages: stagesOf(m.file) }))

  // each stage must pass without a change, or no verdict of it means anything
  for (const stage of stages.values()) {
    stage.dir = copyOf(work, stage.name, stage.tests)
    const base = await runTests(stage.dir, 600_000)
    const verdict = classify(base)
    if (verdict !== 'passed') {
      const error = badBase(verdict, base.output)
      // the report reads this: it does not see the log of this job
      record({ result: 'error', error: error.message, tests: error.tests })
      throw error
    }
    stage.limit = Math.max(Number(values['min-limit']) * 1000, 3 * base.ms)
    console.log(`${stage.tests.length} test files pass without a change in ${base.ms} ms`)
  }

  async function test({ m, stages: list }) {
    const place = `${m.file}:${m.line}:${m.column}`
    const source = readFileSync(join(plugin, m.file), 'utf8')
    const changed = applyMutant(source, m)
    // a change that does not parse would look caught: it is a fault of the tool
    stripTypeScriptTypes(changed)
    for (const { dir, limit } of list) {
      writeFileSync(join(dir, m.file), changed)
      let out
      try {
        out = await runTests(dir, limit)
        if (classify(out) === 'broken') {
          // the machine may have stopped the runner: the change gets a second run
          console.log(`the test runner stopped without a count, so the change runs again: ${place}`)
          out = await runTests(dir, limit)
        }
      } finally {
        writeFileSync(join(dir, m.file), source)
      }
      let verdict = classify(out)
      if (verdict === 'broken') {
        // twice: the change ended the runner, unless it stops without it too
        console.log(`the test runner stopped without a count again: ${place}`)
        if (classify(await runTests(dir, limit)) !== 'passed') throw new Error(`the test run broke:\n${tail(out.output)}`)
        verdict = 'caught'
      }
      if (verdict !== 'passed') return verdict
    }
    return 'survived'
  }

  // one change at a time: the runner already runs the test files side by side
  let errors = 0
  for (const item of queue) {
    const { id, file, line, column, change } = item.m
    const place = `${file}:${line}:${column}`
    const at = Date.now()
    let entry
    if (at >= deadline || errors >= 3) entry = { id, result: 'not run' }
    else {
      try {
        entry = { id, result: await test(item) }
      } catch (error) {
        errors++
        entry = { id, result: 'error', error: `${place}: ${error.message}` }
      }
    }
    entry.ms = Date.now() - at
    record(entry)
    console.log(`${entry.result}\t${entry.ms} ms\t${place}\t${change}${entry.error ? `\n${entry.error}` : ''}`)
  }
  const seconds = Math.round((Date.now() - from) / 1000)
  record({ done: true, seconds })
  console.log(`${queue.length} changes in ${seconds} s`)
  if (errors > 0) process.exitCode = 1
}

// ---------------------------------------------------------------------------

function report() {
  const { title, shards, mutants } = JSON.parse(readFileSync(values.plan, 'utf8'))
  const files = existsSync(values.results) ? readdirSync(values.results, { recursive: true }).filter(f => f.endsWith('.jsonl')) : []
  const results = []
  const errors = []
  const seconds = []
  for (const file of files) {
    for (const text of readFileSync(join(values.results, file), 'utf8').split('\n')) {
      let line
      try {
        line = JSON.parse(text)
      } catch {
        continue // the last line of a job that was stopped
      }
      if (line.done) seconds.push(line.seconds)
      else if (line.result === 'error') errors.push(line.error.split('\n')[0], ...(line.tests ?? []))
      else results.push(line)
    }
  }
  // jobs that fail alike say it once
  const { markdown, failures } = summaryOf({ title, mutants, results, finished: seconds.length, shards, errors: [...new Set(errors)] })
  const took = seconds.length > 0 ? `\n${mutants.length} changes in ${shards} jobs. The longest job took ${Math.max(...seconds)} s.\n` : ''
  // in the log too: the summary cannot be read from the command line
  console.log(markdown + took)
  toSummary(markdown + took)
  for (const failure of failures) console.error(failure)
  if (failures.length > 0) process.exitCode = 1
}

// ---------------------------------------------------------------------------

const work = mkdtempSync(join(tmpdir(), 'mutation-'))
try {
  if (values.out) mkdirSync(dirname(resolve(values.out)), { recursive: true })
  const command = positionals[0]
  if (command === 'plan') await plan(work)
  else if (command === 'run') await run(work)
  else if (command === 'report') report()
  else throw new Error('give a command: plan, run or report')
} catch (error) {
  // a plan that fails still ends with its table, or with the reason
  if (positionals[0] === 'plan') {
    toSummary(summaryOf({ ...picked, results: [], finished: 0, shards: 0, errors: reasonsOf(error) }).markdown)
  }
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true })
}

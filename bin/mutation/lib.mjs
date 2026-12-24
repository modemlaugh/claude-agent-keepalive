// the decisions of a mutation run, apart from the files and the processes.

// jobs that test. with the job that plans and the one that reports, a run has 20
export const MAX_JOBS = 18
// a test file quicker than this is quick: its stages run before the slow ones
const QUICK_MS = 2000
// a job's summary takes 1 MiB
const SUMMARY_BYTES = 900_000

/** the lines a `git diff -U0` adds or changes, `{ path under prefix: [line] }` */
export function changedLines(diff, prefix) {
  const changed = {}
  let file
  let inHeader = false
  for (const row of diff.split('\n')) {
    if (row.startsWith('diff --git ')) {
      inHeader = true
      file = undefined
    } else if (inHeader && row.startsWith(`+++ b/${prefix}`)) {
      file = row.slice(6 + prefix.length)
    } else if (row.startsWith('@@ ')) {
      inHeader = false
      const [, first, count = '1'] = /\+(\d+)(?:,(\d+))?/.exec(row)
      if (file === undefined || count === '0') continue
      changed[file] ??= []
      for (let i = 0; i < Number(count); i++) changed[file].push(Number(first) + i)
    }
  }
  return changed
}

/** the mutants on the lines named: `{ path: [line], or null for the whole file }` */
export function select(mutants, lines) {
  return mutants.filter(m => {
    if (!Object.hasOwn(lines, m.file)) return false
    return lines[m.file] === null || lines[m.file].some(line => line >= m.line && line <= m.endLine)
  })
}

/** reads `file`, `file:line` and `file:first-last`, separated by spaces */
export function parseOnly(spec, mutants) {
  const lines = {}
  for (const word of spec.trim().split(/\s+/)) {
    const match = /^([^:]+?)(?::(\d+)(?:-(\d+))?)?$/.exec(word)
    if (!match) throw new Error(`cannot read "${word}": give file, file:line or file:first-last`)
    const [, file, first, last = first] = match
    if (!mutants.some(m => m.file === file)) throw new Error(`no change in "${file}": name a file as hooks/...`)
    if (first === undefined || lines[file] === null) lines[file] = null
    else {
      lines[file] ??= []
      for (let line = Number(first); line <= Number(last); line++) lines[file].push(line)
    }
  }
  return lines
}

/** what one run of the tests says: passed, caught, timeout or broken */
export function classify({ code, output, killed }) {
  if (killed) return 'timeout'
  // the runner's count comes last: a test may print a line that looks like it
  const count = word => Number([...output.matchAll(new RegExp(`^ *(\\d+) ${word}$`, 'gm'))].at(-1)?.[1] ?? NaN)
  const pass = count('pass')
  const fail = count('fail')
  if (code === 0 && pass > 0 && fail === 0) return 'passed'
  if (code === 0 || !(fail > 0)) return 'broken'
  const late = output.match(/^\s*Error: timed out after \d+ ms\s*$/gm)?.length ?? 0
  return late >= fail ? 'timeout' : 'caught'
}

/** the tests that failed, as `tests/<file>: <name>`, from the runner's output */
export function failingTests(output) {
  const failing = new Set()
  let file
  for (const row of output.split('\n')) {
    const header = /^(tests\/\S+):$/.exec(row)
    if (header) file = header[1]
    const name = /^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(row)?.[1]
    if (name !== undefined) failing.add(file === undefined ? name : `${file}: ${name}`)
  }
  return [...failing]
}

/** the sum of the test times of each test file, from the runner's output */
export function fileTimes(output) {
  const times = {}
  let file
  for (const row of output.split('\n')) {
    const header = /^tests\/(\S+):$/.exec(row)
    if (header) file = header[1]
    const time = /^\((?:pass|fail)\) .*\[([\d.]+)(ms|s)\]$/.exec(row)
    if (file && time) times[file] = (times[file] ?? 0) + Number(time[1]) * (time[2] === 's' ? 1000 : 1)
  }
  return times
}

/**
 * the test files to run for a change in `file`, stage by stage: the quick tests
 * named for the file, then all quick tests, then the slow ones. a change is
 * caught by the first stage that fails, and survives only after all of them.
 * the last two are the same for every file.
 */
export function stagesFor(file, tests, times) {
  const [, core, name] = /^hooks\/(core\/)?(.*)\.ts$/.exec(file) ?? []
  // a test's area is the last word of the file's name: `session-switch.ts` has
  // `switch-core-*`
  const word = name?.split('-').at(-1)
  const area = word === 'index' || word === 'register' ? '' : `${word}-`
  const prefix = `${area}${core ? 'core' : 'engine'}-`
  const quick = tests.filter(t => (times[t] ?? 0) < QUICK_MS)
  const named = quick.filter(t => t.startsWith(prefix))
  const slow = tests.filter(t => !quick.includes(t))
  // when the named tests are all the quick ones, one run of them is enough
  return [named, named.length < quick.length ? quick : [], slow].filter(stage => stage.length > 0)
}

/**
 * the jobs of a run. each gets so many changes that it ends inside its budget
 * although every change needs all the tests, on a machine half as quick as the
 * one that timed `fullMs`, one run of all tests. one change's time is left for
 * the runs without a change. past `MAX_JOBS` the jobs get more.
 */
export function shardsFor(count, fullMs, budgetSeconds) {
  const each = (2 * Math.max(fullMs, 1)) / 1000
  const perJob = Math.max(1, Math.floor(budgetSeconds / each) - 1)
  return Math.min(MAX_JOBS, Math.ceil(count / perJob))
}

export const partsFor = (count, secondsEach, secondsPerJob) =>
  Math.max(1, Math.ceil((count * secondsEach) / (MAX_JOBS * secondsPerJob)))

/** part `part` of `parts`: a run of neighbouring mutants, so a part is a piece of the code */
export function partOf(mutants, part, parts) {
  if (!Number.isInteger(part) || part < 1 || part > parts) throw new Error(`there is no part ${part}: the parts are 1 to ${parts}`)
  const at = k => Math.floor((mutants.length * k) / parts)
  return mutants.slice(at(part - 1), at(part))
}

/** job `shard` of `shards`: every job gets changes from all over, so they take alike */
export const shardOf = (mutants, shard, shards) => mutants.filter((_, i) => i % shards === shard - 1)

// text that markdown leaves alone inside <code> in a table
const code = text => `<code>${text.replace(/[&<>|`*_[\]~\\$]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? `&#${c.charCodeAt(0)};`)}</code>`

function shown(change) {
  if (change.endsWith('` removed')) return `${code(change.slice(1, -9))} removed`
  const at = change.indexOf('` to `')
  if (at === -1) return code(change)
  return `${code(change.slice(1, at))} to ${code(change.slice(at + 6, -1))}`
}

// survivors first: they are what the run is read for
const RESULTS = ['survived', 'not run', 'timed out', 'caught']
const NAMES = { caught: 'caught', survived: 'survived', timeout: 'timed out' }

/** the job summary, and the reasons the run fails. survivors are no reason */
export function summaryOf({ title, mutants, results, finished, shards, errors }) {
  const byId = new Map(results.map(r => [r.id, NAMES[r.result]]))
  const rows = mutants.map(m => ({ ...m, result: byId.get(m.id) ?? 'not run' }))
  const failures = []
  if (finished < shards) failures.push(`only ${finished} of ${shards} jobs ran to their end`)
  failures.push(...errors)
  if (rows.length > 0 && rows.every(r => r.result === 'not run')) failures.push('no change was tested')

  const out = [`## ${title}`, '']
  if (failures.length > 0) out.push('**This run failed.**', '', ...failures.map(f => `- ${code(f)}`), '')
  if (rows.length === 0) {
    // a plan that failed may have picked none: that is not "no change"
    if (failures.length === 0) out.push('No change to test.', '')
  } else {
    const count = (list, result) => list.filter(r => r.result === result).length
    const counts = (name, list) =>
      `| ${name} | ${['caught', 'survived', 'timed out', 'not run'].map(result => count(list, result)).join(' | ')} |`
    out.push('| File | Caught | Survived | Timed out | Not run |', '| --- | ---: | ---: | ---: | ---: |')
    for (const file of [...new Set(rows.map(r => r.file))]) out.push(counts(file, rows.filter(r => r.file === file)))
    out.push(counts('all', rows), '', '| File | Line | Change | Result |', '| --- | ---: | --- | --- |')
    rows.sort((a, b) => RESULTS.indexOf(a.result) - RESULTS.indexOf(b.result))
    let bytes = Buffer.byteLength(out.join('\n'))
    let listed = 0
    for (const r of rows) {
      const row = `| ${r.file} | ${r.line}:${r.column} | ${shown(r.change)} | ${r.result} |`
      bytes += Buffer.byteLength(row) + 1
      if (bytes > SUMMARY_BYTES) break
      out.push(row)
      listed++
    }
    if (listed < rows.length) out.push('', `${rows.length - listed} rows left out: the run's results hold them all.`)
  }
  return { markdown: `${out.join('\n')}\n`, failures }
}

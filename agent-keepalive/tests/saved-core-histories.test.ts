// made-up histories of one helper whose truth is known: its requests, its cache and the pings, with reloads, a /clear, a
// clock that goes back and lists that fail, near the moments that matter. docs/design.md, "What the pings saved": a wait
// whose cache was lost is never counted as kept. the sizes and the times lie in the ranges that were measured.
import { expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG as config, forgetEnds, forgetSums, helperEnded, initialState, pingSettled, sumsOf, tick } from '../hooks/core'
import type { AgentView, CoreState, Kept, LogRecord, PingResult, Usage } from '../hooks/core'
import { MODEL, T0 } from './core-fixtures'

const SECOND = 1_000
const ID = 'helper-a'
type Request = {
  /** its time by the clock, as the list names it */
  at: number
  prompt: number
  /** how much of the prompt it can leave in the cache, and what a ping reads of it */
  level: number
  pinged: number
  read: number
  usage: Usage
  shows: number
  ends: number
  /** the last one of its run */
  isLast?: true
}
type Said = { seed: number; truth: Kept; kept: Kept; tokens: number; read: number; isLongAnswer: boolean; isLast: boolean }

const usageOf = (read: number, write: number, input: number, output = 5): Usage => ({
  cache_read_input_tokens: read, cache_creation_input_tokens: write, input_tokens: input, output_tokens: output,
})
const plus = (a: Usage, b: Usage): Usage =>
  usageOf(a.cache_read_input_tokens + b.cache_read_input_tokens, a.cache_creation_input_tokens + b.cache_creation_input_tokens, a.input_tokens + b.input_tokens, a.output_tokens + b.output_tokens)
const NONE = usageOf(0, 0, 0, 0)

/** the same numbers for the same seed */
function numbers(seed: number) {
  let s = Math.imul(seed, 2_654_435_761) >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
  return { is: (p: number) => next() < p, in: (a: number, b: number) => Math.floor(a + next() * (b - a + 1)) }
}

/** plays one history, and gives what the core said of each wait beside the truth */
function play(seed: number): Said[] {
  const r = numbers(seed)
  /** how often each thing happens in this history: some never do */
  const often = (p: number, a: number, b: number) => (r.is(p) ? r.in(a, b) / 100 : 0)
  const world = {
    head: r.is(0.7) ? r.in(3_000, 10_000) : 0, // what every session shares, and nobody loses
    partPings: often(0.6, 50, 100),
    longAnswers: often(0.5, 10, 60),
    lists: often(0.4, 10, 50), // the list fails
    rows: often(0.4, 30, 100), // no last request at the end of a run
    off: often(0.8, 50, 100),
    fault: (['reload', 'clear', 'clock', undefined] as const)[r.in(0, 3)],
    isNewStart: r.is(0.3),
  }
  const events: { t: number; f: () => void }[] = []
  let now = 0
  const at = (t: number, f: () => void) => void events.push({ t: Math.max(t, now), f })
  let behind = 0 // how far the clock went back
  const clock = () => T0 + now - behind

  // the helper
  const requests: Request[] = []
  let cache: { level: number; until: number }[] = []
  const inCache = (most: number) => Math.min(most, Math.max(world.head, ...cache.filter(c => c.until >= now && c.level <= most).map(c => c.level)))
  const renew = (level: number) => void (cache = [...cache.filter(c => c.until >= now), { level, until: now + config.ttlMs }])
  let prompt = r.in(12_000, 120_000)
  let runs = r.in(1, 4)
  let inList = NONE
  let row: { startTime: number; last?: Request } | undefined
  let start = 0

  function run() {
    let left = r.is(0.6) ? r.in(1, 2) : r.in(1, 5)
    let counts = NONE
    runs--
    if (world.isNewStart || start === 0) start = row?.startTime ?? clock()
    row ??= { startTime: start }
    const send = () => {
      const level = prompt - r.in(1, 12)
      const read = inCache(level)
      const before = requests.at(-1)?.level ?? Math.floor(level / 2)
      const isLong = r.is(world.longAnswers)
      const shows = now + r.in(1_000, 9_000)
      const ends = shows + (isLong ? r.in(100_000, 700_000) : r.is(0.6) ? r.in(300, 4_000) : r.in(4_000, 40_000))
      const usage = usageOf(read, level - read, prompt - level, isLong ? r.in(5_000, 30_000) : r.in(20, 2_500))
      const request: Request = { at: clock(), prompt, level, pinged: r.is(world.partPings) ? before : level, read, usage, shows, ends }
      requests.push(request)
      renew(read)
      renew(level)
      if (world.fault !== undefined && r.is(0.3)) at(r.is(0.5) ? now + r.in(0, 6_000) : ends - r.in(0, 6_000), faults[world.fault])
      at(shows, () => void (row !== undefined && (row.last = request)))
      at(ends, () => {
        inList = plus(inList, usage)
        counts = plus(counts, usage)
        prompt += usage.output_tokens + (r.is(0.25) ? r.in(5_000, 90_000) : r.in(20, 3_000))
        if (--left > 0) at(now + (r.is(0.5) ? r.in(20, 3_000) : r.is(0.1) ? r.in(3_000, 60_000) : r.in(280_000, 700_000)), send)
        else at(now + 20, () => end(request))
      })
    }
    const end = (last: Request) => {
      last.isLast = true
      const isKnown = !r.is(world.rows)
      if (isHere) {
        const listAt = isKnown && !r.is(world.lists) ? last.at : undefined
        keep(helperEnded(state, { helperId: ID, sums: sumsOf([{ ...counts, model: MODEL }], MODEL), model: MODEL, at: clock(), listAt, config }))
      }
      if (r.is(0.35)) row = undefined
      if (runs > 0) at(now + (r.is(0.5) ? r.in(200, 8_000) : r.in(280_000, 700_000)), run)
    }
    send()
  }

  // the plugin
  let state: CoreState = initialState('session', undefined, config)
  let copy = 0
  let isHere = true
  const pings = new Map<number, { prefix: number; read: number; isPart: boolean }>()
  const lines: LogRecord[] = []
  const keep = (out: { state: CoreState; logs: LogRecord[] }) => {
    state = out.state
    lines.push(...out.logs.filter(line => line.event === 'return'))
  }
  const agents = (): AgentView[] => {
    const last = row?.last
    if (row === undefined) return []
    const answered = last === undefined ? 0 : Math.min(1, Math.max(0, (now - last.shows) / (last.ends - last.shows)))
    return [{
      id: ID, kind: 'local_agent', type: 'worker', status: 'running', startTime: row.startTime,
      ...(last === undefined ? {} : {
        lastRequest: { at: last.at, model: MODEL, cacheTtl: '5m' as const },
        tokenCount: last.prompt + Math.floor(last.usage.output_tokens * answered),
        sums: sumsOf([{ ...inList, model: MODEL }], MODEL),
      }),
    }]
  }
  /** the ticks of one copy of the plugin: the first comes a tick after the copy did */
  const ticks = (mine: number, firstTick = true) => {
    if (mine !== copy) return
    const isRead = !r.is(world.lists)
    if (isRead) {
      const out = tick(state, { now: clock(), agents: agents(), config, project: 'p', ...(firstTick ? { firstTick } : {}) })
      keep(out)
      for (const { id } of out.launches) at(now + r.in(50, 1_500), () => ping(id))
    }
    if (events.length === 0) return
    // while nothing happens, the ticks up to the next thing that does are left out, for speed
    const due = (state.helpers[ID]?.base ?? 0) + state.calibration.pingAfterMs - T0 + behind
    const next = Math.min(...events.map(one => one.t), due > now ? due : Infinity) - 3 * config.tickMs
    at((next > now + 2 * config.jumpMs ? next : now + config.tickMs) + r.in(0, 50), () => ticks(mine, firstTick && !isRead))
  }
  const ping = (id: string) => {
    const gen = state.pings[id]?.gen
    const request = requests.find(one => one.at === gen)
    if (request === undefined) return
    const read = inCache(request.pinged)
    const isPart = request.pinged < request.level
    const usage = usageOf(read, isPart ? 0 : request.level - read, isPart ? request.prompt + 50 - read : request.prompt + 50 - request.level)
    renew(isPart ? read : request.level)
    const result: PingResult = { ran: true, usage, model: MODEL }
    const requestAt = clock()
    at(now + r.in(900, 9_000), () => {
      if (!isHere || state.pings[id] === undefined) return
      keep(pingSettled(state, { id, result, requestAt, at: clock(), config }))
      pings.set(request.at, { prefix: request.prompt + 50, read, isPart: isPart && read > 0 })
      if (r.is(world.off)) state = { ...state, pingsOff: true }
    })
  }
  const faults = {
    reload() {
      const mine = ++copy
      isHere = false
      at(now + (r.is(0.7) ? r.in(50, 1_500) : r.in(1_500, 30_000)), () => {
        if (mine !== copy) return
        isHere = true
        state = forgetEnds(state)
        at(now + config.tickMs, () => ticks(mine))
      })
    },
    clear() {
      inList = NONE
      state = forgetSums(state)
    },
    clock: () => void (behind += r.is(0.7) ? r.in(1_000, 40_000) : r.in(40_000, 900_000)),
  }

  at(0, run)
  at(r.in(0, config.tickMs), () => ticks(copy))
  while (events.length > 0 && now < 9_000 * SECOND) {
    events.sort((a, b) => a.t - b.t)
    const next = events.shift()!
    now = next.t
    next.f()
  }

  return lines.flatMap(({ gen, kept, keptTokens = 0 }): Said[] => {
    const i = requests.findIndex(one => one.at === gen)
    const ping = pings.get(gen!)
    // a clock that went back can give one time to two requests
    if (ping === undefined || requests.filter(one => one.at === gen).length > 1) return []
    const read = requests[i + 1]?.read ?? 0
    const truth = i === requests.length - 1 ? 'none' : read * 10 >= ping.prefix * 9 ? 'whole' : ping.isPart && read * 10 >= ping.read * 9 ? 'part' : 'lost'
    return [{ seed, truth, kept: kept!, tokens: keptTokens, read, isLongAnswer: requests.slice(i, i + 2).some(one => one.ends - one.shows >= 100_000), isLast: requests[i]!.isLast === true }]
  })
}

// the first thousand, and some in which an earlier rule went wrong: a lost cache as kept, a part as the whole, a wait
// that went on as `none`, more tokens than were read
const SEEDS = [
  ...Array.from({ length: 1_000 }, (_, i) => i + 1),
  2_999, 3_650, 7_692, 11_023, 12_290, 14_239, 15_177, 16_927, 17_625, 17_985, 18_609, 18_744, 19_468, 19_472, 21_449, 23_225, 24_943,
  25_602, 28_093, 29_906, 32_056, 39_664, 39_998, 40_451, 41_736, 43_106, 45_471, 48_809, 51_611, 51_910, 54_421, 54_500, 56_514,
]

test('no lost cache is counted as kept, no more is said than was read back, and a kept one is `lost` only after a long answer', { timeoutMs: 300 * SECOND }, () => {
  const said = SEEDS.flatMap(play)
  const isKept = (kept: Kept) => kept === 'whole' || kept === 'part'
  const wrong = said.filter(one =>
    isKept(one.kept)
      ? !isKept(one.truth) || (one.kept === 'whole' && one.truth === 'part') || one.tokens > one.read
      // docs/design.md, "What the rule does not cover": both answers can end within one tick
      : (one.kept === 'lost' && isKept(one.truth) && !one.isLongAnswer) || (one.kept === 'none' && !one.isLast))
  expect(wrong.slice(0, 3)).toEqual([])
  // and it does say something
  const count = (kept: Kept) => said.filter(one => one.truth === kept && one.kept === kept).length
  expect(count('whole')).toBeGreaterThan(250)
  expect(count('part')).toBeGreaterThan(100)
  expect(count('lost')).toBeGreaterThan(120)
})

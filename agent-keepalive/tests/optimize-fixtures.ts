// shared builders for the tests of the optimize command's core
// (tests/optimize-core-*.test.ts). every log here is made up: round numbers,
// short ids, paths that name nobody.
import { logReader } from '../hooks/core/optimize'
import type { Log, Places, Run, RunRequest, Wait } from '../hooks/core/optimize'

/** the start of most windows; a row's time is in seconds after it */
export const T = Date.parse('2026-12-01T00:00:00.000Z')

export type RowOver = {
  r?: unknown
  w?: number
  /** the part of `w` written to the one-hour cache */
  h?: number
  i?: unknown
  model?: unknown
  entrypoint?: unknown
  cwd?: unknown
  side?: unknown
  /** `attributionAgent`, a helper's agent type: at the top of the row, left out by default */
  agent?: unknown
  timestamp?: unknown
  /** in place of the whole `message.usage` */
  usage?: unknown
}

/** the JSON line of an assistant row. a field given as `undefined` is left out */
export function row(id: unknown, at: number, over: RowOver = {}): string {
  const given = <K extends keyof RowOver>(key: K, otherwise: unknown) => (key in over ? over[key] : otherwise)
  const w = over.w ?? 0
  const h = over.h ?? 0
  return JSON.stringify({
    type: 'assistant',
    timestamp: given('timestamp', new Date(T + Math.round(at * 1000)).toISOString()),
    entrypoint: given('entrypoint', 'cli'),
    cwd: given('cwd', '/p/a'),
    isSidechain: given('side', false),
    attributionAgent: over.agent,
    message: {
      id,
      model: given('model', 'claude-opus-5-6'),
      usage: given('usage', {
        cache_read_input_tokens: given('r', 0),
        cache_creation_input_tokens: w,
        cache_creation: { ephemeral_5m_input_tokens: w - h, ephemeral_1h_input_tokens: h },
        input_tokens: given('i', 0),
        output_tokens: 7,
      }),
    },
  })
}

export const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)

/** a log whose bytes all come in one piece, each line with its newline */
export function readSince(since: number, path: string, ...lines: string[]): Log {
  const reader = logReader(path, since)
  reader.push(bytesOf(lines.map((line) => `${line}\n`).join('')))
  return reader.end()
}

export const read = (path: string, ...lines: string[]): Log => readSince(T, path, ...lines)

/** a log of these bytes, pushed in the pieces that the cuts make */
export function readPieces(bytes: Uint8Array, cuts: readonly number[], path = 'p/s.jsonl', since = T): Log {
  const reader = logReader(path, since)
  let from = 0
  for (const to of [...cuts, bytes.length]) {
    reader.push(bytes.subarray(from, to))
    from = to
  }
  return reader.end()
}

export const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  id: 'x',
  start: T,
  ttl: '5m',
  model: 'claude-opus-5-6',
  read: 0,
  write: 0,
  ...over,
})

export const run = (over: Partial<Run> = {}): Run => ({
  path: 'p/s.jsonl',
  kind: 'main',
  ttl: '5m',
  start: T,
  end: T,
  folder: '/p/a',
  requests: [],
  ...over,
})

/** a wait of ten minutes; `lost` follows the design's rule only where a test makes it so */
export const wait = (over: Partial<Wait> = {}): Wait => ({
  ms: 600_000,
  cached: 100_000,
  before: '5m',
  isLost: false,
  lost: 0,
  ...over,
})

// runs of one shape each, all with read price 0.05 (two fortieths for a token)

type Of = Partial<Pick<Run, 'kind' | 'agentType' | 'start' | 'end'>>

/** one request that writes 100,000 s: 5,000,000 s at five minutes, 8,000,000 s at one hour */
export const U = (folder: string | undefined, s = 1, over: Of = {}): Run =>
  run({ folder, requests: [req({ start: over.start ?? T, write: 100_000 * s })], ...over })

/** as `U`, on the one-hour cache */
export const H = (folder: string | undefined, s = 1, over: Of = {}): Run =>
  run({ folder, ttl: '1h', requests: [req({ ttl: '1h', write: 100_000 * s })], ...over })

/** a lost wait of ten minutes: 10,000,000 s at five minutes, 8,200,000 s at one hour, plus 2 r at both */
export const Y = (folder: string | undefined, s = 1, r = 0, over: Of = {}): Run =>
  run({
    folder,
    requests: [
      req({ write: 100_000 * s }),
      req({ write: 100_000 * s, wait: wait({ cached: 100_000 * s, isLost: true, lost: 100_000 * s }) }),
      req({ read: r }),
    ],
    ...over,
  })

/** on one hour, a kept wait: 8,200,000 at one hour, 10,000,000 at five minutes */
export const K = (folder: string | undefined, over: Of = {}): Run =>
  run({
    folder,
    ttl: '1h',
    requests: [
      req({ ttl: '1h', write: 100_000 }),
      req({ ttl: '1h', read: 100_000, wait: wait({ before: '1h' }) }),
    ],
    ...over,
  })

/** a kept wait of ten minutes: 5,200,000 at five minutes, 8,200,000 at one hour, for a main conversation */
export const Z = (folder: string | undefined, over: Of = {}): Run =>
  run({
    folder,
    requests: [req({ write: 100_000 }), req({ read: 100_000, wait: wait({ isLost: false }) })],
    ...over,
  })

export const places: Places = {
  home: '/home/u',
  config: '/home/u/.claude',
  temp: ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/scratch/t'],
}

export const SETTINGS_PLACES =
  'The places that the plugin looked at, the first that is set decides. For the main conversation: FORCE_PROMPT_CACHING_5M, CLAUDE_CODE_PROMPT_CACHE_TTL, promptCacheTtl in the settings, ENABLE_PROMPT_CACHING_1H. For everything else: FORCE_PROMPT_CACHING_5M, CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL, subagentPromptCacheTtl in the settings, an agent\'s own file (not read), ENABLE_PROMPT_CACHING_1H. "The settings" are, in this order: the managed ones, those given with --settings, the project\'s local file, the project\'s file, the user\'s file.'

// docs/design.md, "What is taken from a row": the reader of one log, bytes in
// and requests out.
import { describe, expect, test } from 'claude-code/testing'
import { MAX_LINE_BYTES, logReader } from '../hooks/core/optimize'
import { T, bytesOf, read, readPieces, row } from './optimize-fixtures'

const ids = (log: { requests: { id: string }[] }) => log.requests.map((r) => r.id)
const counts = (r: { read: number; write: number; writeHour: number; input: number }) => [r.read, r.write, r.writeHour, r.input]

/** bytes pushed in pieces of `size` bytes */
const inPieces = (bytes: Uint8Array, size: number) =>
  readPieces(bytes, Array.from({ length: Math.floor(bytes.length / size) }, (_, i) => (i + 1) * size))

describe('A request is made of the rows of one id', () => {
  test('a row gives a request with the listed fields and no other', () => {
    expect(read('p/s.jsonl', row('A', 0, { r: 10, w: 20, h: 5, i: 3 }))).toStrictEqual({
      path: 'p/s.jsonl',
      broken: 0,
      requests: [
        {
          id: 'A',
          start: T,
          end: T,
          model: 'claude-opus-5-6',
          entrypoint: 'cli',
          cwd: '/p/a',
          isSidechain: false,
          read: 10,
          write: 20,
          writeHour: 5,
          input: 3,
        },
      ],
    })
  })

  test('the rows of one id are one request: first time, last time, largest counts', () => {
    const log = read(
      'p/s.jsonl',
      row('A', 0, { w: 5, h: 5, i: 3 }),
      row('B', 1),
      row('A', 2, { w: 9, h: 9, i: 1 }),
      row('A', 1, { w: 7, r: 4, i: 2 }),
    )
    expect(ids(log)).toEqual(['A', 'B'])
    const a = log.requests[0]!
    expect([a.start, a.end]).toEqual([T, T + 2000])
    expect(counts(a)).toEqual([4, 9, 9, 3])
  })

  test('each count is the largest of the rows, whichever row has it', () => {
    const [a] = read(
      'p/s.jsonl',
      row('A', 0, { r: 1, w: 1, h: 1, i: 1 }),
      row('A', 1, { r: 8, w: 7, h: 6, i: 5 }),
      row('A', 2, { r: 2, w: 2, h: 2, i: 2 }),
    ).requests
    expect(counts(a!)).toEqual([8, 7, 6, 5])
  })

  test('rows out of order in time give the earliest start and the latest end', () => {
    const [a] = read('p/s.jsonl', row('A', 5), row('A', 3), row('A', 9), row('A', 7)).requests
    expect([a!.start, a!.end]).toEqual([T + 3000, T + 9000])
  })

  test('the model, entrypoint and cwd are those of the first of its rows that has one', () => {
    const [a] = read(
      'p/s.jsonl',
      row('A', 0, { model: undefined, entrypoint: undefined, cwd: undefined }),
      row('A', 1, { model: 'm1', entrypoint: 'sdk-ts', cwd: '/p/b' }),
      row('A', 2, { model: 'm2', entrypoint: 'cli', cwd: '/p/c' }),
    ).requests
    expect([a!.model, a!.entrypoint, a!.cwd]).toEqual(['m1', 'sdk-ts', '/p/b'])
  })

  test('an empty or a non-text field counts as missing', () => {
    const [a] = read('p/s.jsonl', row('A', 0, { model: '', entrypoint: 5, cwd: null })).requests
    expect(a!.id).toBe('A')
    expect([a!.model, a!.entrypoint, a!.cwd]).toEqual([undefined, undefined, undefined])
  })

  test('one row with isSidechain true makes the request a sidechain\'s', () => {
    const log = read('p/s.jsonl', row('A', 0, { side: false }), row('A', 1, { side: true }), row('A', 2, { side: false }))
    expect(log.requests.map((r) => r.isSidechain)).toEqual([true])
  })
})

describe('Rows that are left out, and broken rows', () => {
  test('a row at the window\'s start counts, one 1 ms older does not', () => {
    const log = read('p/s.jsonl', row('A', 0), row('B', -0.001))
    expect(ids(log)).toEqual(['A'])
    expect(log.broken).toBe(0)
  })

  test('a request that crosses the window\'s start has only the rows inside', () => {
    const [a] = read('p/s.jsonl', row('A', -1, { w: 99 }), row('A', 1, { w: 5 })).requests
    expect([a!.start, a!.write]).toEqual([T + 1000, 5])
  })

  test('a synthetic row is left out and not counted', () => {
    const log = read('p/s.jsonl', row('A', 0, { model: '<synthetic>', w: 9 }), row(undefined, 0, { model: '<synthetic>' }), row('B', 1))
    expect(ids(log)).toEqual(['B'])
    expect(log.broken).toBe(0)
  })

  test('a line that does not parse is counted and passed over', () => {
    const log = read('p/s.jsonl', '{broken', row('A', 0), 'not json "usage"')
    expect(ids(log)).toEqual(['A'])
    expect(log.broken).toBe(2)
  })

  test('a row with no message id is counted and passed over', () => {
    const log = read('p/s.jsonl', row(undefined, 0), row('', 0), row(7, 0))
    expect(log.requests).toEqual([])
    expect(log.broken).toBe(3)
  })

  test('a row with no valid timestamp is counted and passed over', () => {
    const log = read(
      'p/s.jsonl',
      row('A', 0, { timestamp: undefined }),
      row('B', 0, { timestamp: 'yesterday' }),
      row('C', 0, { timestamp: 1796083200000 }),
    )
    expect(log.requests).toEqual([])
    expect(log.broken).toBe(3)
  })

  test('other kinds of row are passed over and not counted', () => {
    const at = '"timestamp":"2026-12-01T00:00:00.000Z"'
    const log = read(
      'p/s.jsonl',
      '{"type":"user","message":{"content":"x"}}',
      `{"type":"user",${at},"message":{"id":"U","usage":{"input_tokens":1}}}`,
      `{"type":"assistant",${at},"message":{"id":"A"}}`,
      `{"type":"assistant",${at},"message":{"id":"B","usage":[]}}`,
      `{"type":"assistant",${at},"message":{"id":"C","usage":7}}`,
      `{"type":"assistant",${at},"message":null}`,
      '[{"type":"assistant"}]',
      '123',
      'null',
      '"assistant"',
      '',
      '   ',
      '\t\r',
      row('D', 0),
    )
    expect(ids(log)).toEqual(['D'])
    expect(log.broken).toBe(0)
  })

  test('bytes that are not UTF-8 are replaced, and the row counts', () => {
    const [before, after] = row('A', 0, { cwd: '/p/#' }).split('#')
    const bytes = new Uint8Array([...bytesOf(before!), 0xff, ...bytesOf(`${after}\n`)])
    const log = readPieces(bytes, [])
    expect(ids(log)).toEqual(['A'])
    expect(log.broken).toBe(0)
    expect(log.requests[0]!.cwd).toBe('/p/\ufffd')
  })
})

describe('Lines and pieces', () => {
  test('the last line needs no newline', () => {
    expect(ids(readPieces(bytesOf(row('A', 0)), []))).toEqual(['A'])
  })

  test('a last line that was cut is a broken row', () => {
    const log = readPieces(bytesOf(`${row('A', 0)}\n${row('B', 1).slice(0, 40)}`), [])
    expect(ids(log)).toEqual(['A'])
    expect(log.broken).toBe(1)
  })

  const three = () => bytesOf(`${row('A', 0, { cwd: '/p/é😀' })}\n{broken\n${row('B', 1)}`)

  test('a cut at any byte gives the same log', () => {
    const bytes = three()
    const whole = readPieces(bytes, [])
    expect(ids(whole)).toEqual(['A', 'B'])
    expect(whole.broken).toBe(1)
    expect(whole.requests[0]!.cwd).toBe('/p/é😀')
    for (let n = 0; n <= bytes.length; n++) expect(readPieces(bytes, [n]), `cut at ${n}`).toEqual(whole)
  })

  test('pushes of one byte give the same log', () => {
    const bytes = three()
    const log = inPieces(bytes, 1)
    expect(log).toEqual(readPieces(bytes, []))
    expect(ids(log)).toEqual(['A', 'B'])
  })

  test('a line longer than several pieces is one row', () => {
    const long = JSON.stringify({ ...JSON.parse(row('A', 0, { w: 5 })), text: 'x'.repeat(3_000_000) })
    const log = inPieces(bytesOf(`${long}\n${row('B', 1)}\n`), 1_000_000)
    expect(ids(log)).toEqual(['A', 'B'])
    expect(log.requests[0]!.write).toBe(5)
    expect(log.broken).toBe(0)
  })

  /** a row of exactly this many bytes, without its newline */
  const rowOf = (length: number) => {
    const head = `${row('A', 0).slice(0, -1)},"text":"`
    return `${head}${'x'.repeat(length - head.length - 2)}"}`
  }

  test('a line of 32 MiB is read, one byte more is a broken row', () => {
    for (const [length, kept, broken] of [
      [MAX_LINE_BYTES, ['A', 'B'], 0],
      [MAX_LINE_BYTES + 1, ['B'], 1],
    ] as const) {
      const bytes = bytesOf(`${rowOf(length)}\n${row('B', 1)}\n`)
      for (const log of [readPieces(bytes, []), inPieces(bytes, 4_194_304)]) {
        expect(ids(log), String(length)).toEqual([...kept])
        expect(log.broken, String(length)).toBe(broken)
      }
    }
  })

  test('the reader goes on after the end of a line that is too long', () => {
    const reader = logReader('p/s.jsonl', T)
    const piece = new Uint8Array(4_194_304).fill(0x78)
    for (let i = 0; i < 9; i++) reader.push(piece)
    reader.push(bytesOf(`\n${row('A', 0)}\n`))
    const log = reader.end()
    expect(ids(log)).toEqual(['A'])
    expect(log.broken).toBe(1)
  })

  test('a line that is too long is broken also when it parses, and when it is the last one', () => {
    const log = readPieces(bytesOf(`{"a":"${'x'.repeat(34_000_000)}"}`), [])
    expect(log.requests).toEqual([])
    expect(log.broken).toBe(1)
  })

  test('the reader leaves the bytes that it got unchanged, and does not keep them', () => {
    const bytes = bytesOf(`${row('A', 0)}\n${row('B', 1)}`)
    const before = bytes.slice()
    const reader = logReader('p/s.jsonl', T)
    reader.push(bytes)
    expect(bytes).toEqual(before)
    // the caller may use its buffer again
    bytes.fill(0x20)
    expect(ids(reader.end())).toEqual(['A', 'B'])
  })
})

describe('The token counts of a row', () => {
  const usage = (over: Record<string, unknown>) => row('A', 0, { usage: over })

  test('a count above 2^53, or with a fraction, is 0: the sums stay exact whole numbers', () => {
    const log = read('p/s.jsonl', usage({ cache_read_input_tokens: 1e308, cache_creation_input_tokens: 2 ** 53, input_tokens: 1.5 }))
    expect(log.requests.map(counts)).toEqual([[0, 0, 0, 0]])
    const most = read('p/s.jsonl', usage({ cache_read_input_tokens: 2 ** 53 - 1 }))
    expect(most.requests.map(counts)).toEqual([[2 ** 53 - 1, 0, 0, 0]])
  })

  test('a count that is missing, negative, not finite or not a number is 0', () => {
    const odd = usage({ input_tokens: -5, cache_creation_input_tokens: '9' })
    const huge = row('B', 1, { usage: { cache_read_input_tokens: 424242, input_tokens: 1 } }).replace('424242', '1e999')
    const log = read('p/s.jsonl', odd, huge)
    expect(log.requests.map(counts)).toEqual([
      [0, 0, 0, 0],
      [0, 0, 0, 1],
    ])
    expect(log.broken).toBe(0)
  })

  test('a split that is absent leaves the total, with nothing in the one-hour part', () => {
    const [a] = read('p/s.jsonl', usage({ cache_creation_input_tokens: 500 })).requests
    expect([a!.write, a!.writeHour]).toEqual([500, 0])
  })

  test('the written tokens are the larger of the total and the sum of the split', () => {
    const parts = { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 }
    for (const [total, write] of [
      [500, 500],
      [100, 300],
      [undefined, 300],
    ]) {
      const [a] = read('p/s.jsonl', usage({ cache_creation_input_tokens: total, cache_creation: parts })).requests
      expect([a!.write, a!.writeHour], String(total)).toEqual([write!, 200])
    }
  })
})

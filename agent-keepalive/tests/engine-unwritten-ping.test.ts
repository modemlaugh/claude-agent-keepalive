// through the wiring: a helper on its first request. Its ping reads the system
// prompt and the tools, and writes nothing (docs/design.md, "A ping's
// outcome"), so it is the only one until the helper's next request.
import { expect, test } from 'claude-code/testing'
import { LONG, SECOND, T0, answer, at, callsOf, emptyReply, logLines, row, session, statusLine } from './engine-harness'

const HEAD_ONLY = { input_tokens: 70_000, output_tokens: 1, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 0 }

test('a ping that read a part and wrote nothing is the only one of its generation; the next request gets its ping', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
  answer(w, 'helper-a', emptyReply(HEAD_ONLY), emptyReply())
  await at(w, 330 * SECOND)
  expect(callsOf(w, 'helper-a').map(one => (one.at - T0) / SECOND)).toEqual([270])
  expect(logLines(w).map(one => [one.event, one.outcome ?? one.reason])).toEqual([['ping', 'partly'], ['stop', 'suspended']])
  expect(await statusLine($, w, 'base')).toBe('base')
  // the helper's second request, 330 s after the first one.
  const found = w.agents.find(one => one.id === 'helper-a')
  if (found?.lastRequest === undefined) throw new Error('no request of helper-a')
  found.lastRequest = { ...found.lastRequest, at: T0 + 330 * SECOND }
  await at(w, 605 * SECOND)
  expect(callsOf(w, 'helper-a').map(one => (one.at - T0) / SECOND)).toEqual([270, 600])
  expect(await statusLine($, w, 'base')).toBe('base ♨️1')
})

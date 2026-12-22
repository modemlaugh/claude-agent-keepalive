// through the wiring: a helper that waits in the foreground with a large last
// message. Its pings read the rest and write nothing (docs/design.md, "A ping's
// outcome").
import { expect, test } from 'claude-code/testing'
import { LONG, SECOND, T0, answer, at, callsOf, emptyReply, logLines, release, row, session, statusLine } from './engine-harness'

const PART = { input_tokens: 30_000, output_tokens: 1, cache_read_input_tokens: 70_000, cache_creation_input_tokens: 0 }

test('renews the read part until its spending reaches the saving, with no status mark', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
  answer(w, 'helper-a', emptyReply(PART), emptyReply(PART), emptyReply(PART))
  // At read price 0.05, each ping costs 33505 and renews a saving of
  // 84000 weighted tokens. Two fit; the third crosses the line and stops.
  for (const seconds of [270, 540, 810]) {
    await at(w, seconds * SECOND - 1)
    expect(callsOf(w, 'helper-a').length).toBe(seconds / 270 - 1)
    await at(w, (seconds + 2) * SECOND)
    expect(callsOf(w, 'helper-a').map(c => (c.at - T0) / SECOND)).toEqual([270, 540, 810].filter(t => t <= seconds))
    expect(logLines(w).filter(l => l.event === 'stop').length).toBe(seconds === 810 ? 1 : 0)
    expect(await statusLine($, w, 'base')).toBe('base')
  }
  await at(w, 1_200 * SECOND)
  expect(callsOf(w, 'helper-a')).toHaveLength(3)
  expect(logLines(w).map(l => [l.event, l.outcome ?? l.reason])).toEqual([
    ['ping', 'partly'], ['ping', 'partly'], ['ping', 'partly'], ['stop', 'suspended'],
  ])
  expect(await statusLine($, w, 'base')).toBe('base')
})

test('removes a drawn warm mark as soon as a partial renewal settles', { timeoutMs: LONG }, async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
  answer(w, 'helper-a', emptyReply(), 'held')
  await at(w, 272 * SECOND)
  expect(await statusLine($, w, 'base')).toBe('base ♨️1')
  await at(w, 542 * SECOND)
  expect(w.redraws.map(r => r.at - T0)).toEqual([270 * SECOND])
  await release(w, 'helper-a', emptyReply(PART))
  expect(w.redraws.map(r => r.at - T0)).toEqual([270 * SECOND, 542 * SECOND])
  expect(await statusLine($, w, 'base')).toBe('base')
})

// the constants of docs/design.md's table, as the core exports them.
import { expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG, PING_PROMPT } from '../hooks/core'

test('the default config holds the values of the design table', () => {
  expect(DEFAULT_CONFIG).toEqual({
    tickMs: 5000,
    ttlMs: 300000,
    pingAfterStartMs: 270000,
    pingAfterMinMs: 150000,
    missStepMs: 15000,
    safetyMs: 5000,
    defaultDelayMs: 10000,
    lateToleranceMs: 5000,
    jumpMs: 30000,
    samples: 20,
    maxInFlight: 3,
    deadlineMs: 60000,
    backoffBaseMs: 30000,
    backoffMaxMs: 600000,
    maxLaunchFailures: 2,
    maxUnsharedPings: 2,
    unsharedForgetMs: 2592000000,
  })
})

test('the ping prompt asks for one word and no tools', () => {
  expect(PING_PROMPT).toContain('single word ok')
  expect(PING_PROMPT).toContain('use no tools')
})

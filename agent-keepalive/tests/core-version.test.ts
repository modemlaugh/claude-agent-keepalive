// docs/design.md, "The Claude Code version" and "Edge cases", "The version":
// which versions the plugin runs on.
import { expect, test } from 'claude-code/testing'
import { MIN_VERSION, isSupported } from '../hooks/core'

test('the first version the plugin runs on is 2.1.339', () => {
  expect(MIN_VERSION).toBe('2.1.339')
})

for (const version of [
  '2.1.339',
  '2.1.354',
  '2.1.340-dev',
  '2.1.340-dev.20260920.t101500.sha1a2b3c4',
  '2.1.339-dev',
  '2.1.1000',
  '2.2.0',
  '3.0.0',
  '2.1.354 (Claude Code)',
]) {
  test(`isSupported: ${version} is new enough`, () => {
    expect(isSupported(version)).toBe(true)
  })
}

for (const version of [
  '2.1.338',
  '2.1.338-dev',
  '2.1.99',
  '2.0.999',
  '1.9.999',
  '2.1',
  '2.1.x',
  '2.1.339.4',
  '2.1.339beta',
  'v2.1.354',
  'nightly',
  '',
  undefined,
  null,
  2.1,
  {},
]) {
  test(`isSupported: ${typeof version === 'string' ? `'${version}'` : JSON.stringify(version)} is too old, or cannot be read`, () => {
    expect(isSupported(version)).toBe(false)
  })
}

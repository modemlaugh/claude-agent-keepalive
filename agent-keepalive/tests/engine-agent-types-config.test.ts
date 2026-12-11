// the config the wiring passes to the core: docs/design.md, "Agent types".
// `{ ...DEFAULT_CONFIG, agentTypes: ["general-purpose", ...names] }`, the
// names read from the option by the design's rule; a missing value, or one
// that is not a string, counts as empty. the engine fills in the manifest's
// default for a missing value and refuses to load a value that is not a
// string, so no engine test can hand the wiring either: the wiring's own
// reading of its options (configOf) is tested here, with the texts generated
// from a fixed seed and compared with the reference model, optionNames.
import { describe, expect, test } from 'claude-code/testing'
import type { PluginOptions } from 'claude-code'
import { DEFAULT_CONFIG } from '../hooks/core'
import { configOf } from '../hooks/register'
import { forCases } from './core-fixtures'
import { optionNames, optionText } from './engine-harness'

const expected = (value: unknown) => ({ ...DEFAULT_CONFIG, agentTypes: ['general-purpose', ...optionNames(value)] })

describe('the wiring reads the option agentTypes', () => {
  const SEED = 0x6a7e_00c0
  const COUNT = 1000
  test(`each option text gives general-purpose and the names of the rule, in order, the rest of the config the default (seed ${SEED}, ${COUNT} cases)`, () => {
    const seen = new Set<string>()
    forCases(SEED, COUNT, r => optionText(r), text => {
      const pieces = text.split(',')
      const names = pieces.map(piece => piece.trim())
      if (names.some(name => name === '')) seen.add('an empty name')
      if (names.some((name, i) => name !== '' && names.indexOf(name) !== i)) seen.add('a repeat')
      if (pieces.some(piece => piece !== piece.trim() && piece.trim() !== '')) seen.add('spaces around a name')
      if (names.some(name => name.includes(' '))) seen.add('a space inside a name')
      if (names.some(name => /[^\x00-\x7f]/.test(name))) seen.add('a name outside ASCII')
      if (names.includes('general-purpose')) seen.add('general-purpose named')
      if (pieces.length > 1 && names.every(name => name === '')) seen.add('commas and spaces only')
      expect(configOf({ agentTypes: text })).toEqual(expected(text))
    })
    const kinds = ['an empty name', 'a repeat', 'spaces around a name', 'a space inside a name', 'a name outside ASCII', 'general-purpose named', 'commas and spaces only']
    expect(kinds.filter(kind => !seen.has(kind))).toEqual([])
  })

  test('fixed texts: spaces around and inside, empty names, repeats, commas or spaces only', () => {
    const cases: [string, string[]][] = [
      ['', []],
      ['   ', []],
      [',', []],
      [' , ,, ', []],
      ['Explore', ['Explore']],
      ['  Explore  ', ['Explore']],
      ['Explore,Explore', ['Explore']],
      [' Explore , Explore,, Plan ', ['Explore', 'Plan']],
      ['Explore, explore', ['Explore', 'explore']],
      ['my agent', ['my agent']],
      ['Explore;Plan', ['Explore;Plan']],
      ['Explore Plan', ['Explore Plan']],
      ['__proto__, toString', ['__proto__', 'toString']],
      ['Ébauche,エージェント', ['Ébauche', 'エージェント']],
    ]
    for (const [text, names] of cases) expect(configOf({ agentTypes: text }).agentTypes, JSON.stringify(text)).toEqual(['general-purpose', ...names])
  })

  test('a missing value, or one that is not a string, counts as empty, and nothing throws', () => {
    const values: unknown[] = [undefined, null, 0, 5, Number.NaN, true, false, [], ['Explore'], {}, { toString: () => 'Explore' }]
    expect(configOf({})).toEqual(expected(undefined))
    // no options at all
    expect(configOf(undefined as unknown as PluginOptions)).toEqual(expected(undefined))
    expect(configOf(null as unknown as PluginOptions)).toEqual(expected(undefined))
    for (const value of values) {
      const options = { agentTypes: value } as unknown as PluginOptions
      expect(configOf(options), String(value)).toEqual(expected(undefined))
    }
  })

  test('the default config is left as it was', () => {
    configOf({ agentTypes: 'Explore, Plan' })
    expect(DEFAULT_CONFIG.agentTypes).toEqual(['general-purpose'])
  })
})

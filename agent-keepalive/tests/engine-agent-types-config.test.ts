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
import { NOT_COMMAS, WHITE_SPACE, optionNames, widerOptionText } from './engine-harness'

const expected = (value: unknown) => ({ ...DEFAULT_CONFIG, agentTypes: ['general-purpose', ...optionNames(value)] })

/** a character as its code point, for the names of the kinds of text */
const codeOf = (text: string): string => [...text].map(ch => `U+${ch.codePointAt(0)!.toString(16).padStart(4, '0')}`).join(' ')

/** the white space before and after the name of a piece */
const around = (piece: string): string => piece.slice(0, piece.length - piece.trimStart().length) + piece.slice(piece.trimEnd().length)

describe('the wiring reads the option agentTypes', () => {
  const SEED = 0x6a7e_00c0
  const COUNT = 1000
  test(`each option text gives general-purpose and the names of the rule, in order, the rest of the config the default (seed ${SEED}, ${COUNT} cases)`, () => {
    const seen = new Set<string>()
    forCases(SEED, COUNT, r => widerOptionText(r), text => {
      const pieces = text.split(',')
      const names = pieces.map(piece => piece.trim())
      if (names.some(name => name === '')) seen.add('an empty name')
      if (names.some((name, i) => name !== '' && names.indexOf(name) !== i)) seen.add('a repeat')
      if (pieces.some(piece => piece !== piece.trim() && piece.trim() !== '')) seen.add('spaces around a name')
      if (names.some(name => name.includes(' '))) seen.add('a space inside a name')
      if (names.some(name => /[^\x00-\x7f]/.test(name))) seen.add('a name outside ASCII')
      if (names.includes('general-purpose')) seen.add('general-purpose named')
      if (pieces.length > 1 && names.every(name => name === '')) seen.add('commas and spaces only')
      for (const piece of pieces) {
        if (piece.trim() === '') continue
        for (const ch of around(piece)) seen.add(`${codeOf(ch)} around a name`)
      }
      for (const name of names) {
        for (const ch of WHITE_SPACE) if (name.includes(ch)) seen.add(`${codeOf(ch)} inside a name`)
        for (const ch of NOT_COMMAS) if (name.includes(ch)) seen.add(`${codeOf(ch)} inside a name`)
      }
      expect(configOf({ agentTypes: text })).toEqual(expected(text))
    })
    const kinds = [
      'an empty name',
      'a repeat',
      'spaces around a name',
      'a space inside a name',
      'a name outside ASCII',
      'general-purpose named',
      'commas and spaces only',
      // each kind of white space around a name, and inside one; each character that is no comma, inside a name
      ...WHITE_SPACE.map(ch => `${codeOf(ch)} around a name`),
      ...WHITE_SPACE.map(ch => `${codeOf(ch)} inside a name`),
      ...NOT_COMMAS.map(ch => `${codeOf(ch)} inside a name`),
    ]
    expect(kinds.filter(kind => !seen.has(kind))).toEqual([])
  })

  test('fixed texts: spaces and other white space around and inside, empty names, repeats, commas or white space only, characters that are no comma', () => {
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
      // white space of other kinds around a name: trimmed
      ['Explore,\tPlan', ['Explore', 'Plan']],
      ['\tExplore\t', ['Explore']],
      ['Explore\n', ['Explore']],
      ['Explore\r\n,Plan\r\n', ['Explore', 'Plan']],
      ['\v\fExplore', ['Explore']],
      ['\u00a0Explore\u00a0,\u3000Plan\u3000', ['Explore', 'Plan']],
      ['\u2003Explore\u202f', ['Explore']],
      ['\ufeffExplore', ['Explore']],
      ['\u2028Explore\u2029', ['Explore']],
      ['Explore,\u00a0Explore', ['Explore']],
      ['\t,\n, \u3000 ,', []],
      // white space inside a name, and characters that are no comma: the name keeps them
      ['Explore\nPlan', ['Explore\nPlan']],
      ['Explore\r\nPlan', ['Explore\r\nPlan']],
      ['Explore\tPlan', ['Explore\tPlan']],
      ['Explore\u3000Plan', ['Explore\u3000Plan']],
      ['Explore|Plan', ['Explore|Plan']],
      ['Explore/Plan', ['Explore/Plan']],
      ['Explore\u3001Plan', ['Explore\u3001Plan']],
      ['Explore\uff0cPlan', ['Explore\uff0cPlan']],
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

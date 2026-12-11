// the option agentTypes, read by the wiring: docs/design.md, "Agent types".
// each test loads the plugin with one option text, given through the test's
// `options` as the value stored in settings, and lists one helper of each
// type the text could mean; the helpers pinged are exactly those of
// general-purpose and of the names the design's rule gives (optionNames,
// the reference model). the texts are fixed ones and ones generated from a
// fixed seed; each test's name carries its seed, its case and its text. the
// texts hold white space of every kind around and inside names, and
// characters that are no comma.
import { expect, test } from 'claude-code/testing'
import { seeded } from './core-fixtures'
import { NOT_COMMAS, SECOND, T0, WHITE_SPACE, at, logLines, optionNames, row, session, widerOptionText } from './engine-harness'

const SEED = 0x6a7e_0028
const GENERATED = 30
// texts the rule must read in a given way: empty, of commas or spaces only,
// names with spaces around them and inside, repeats, names that differ by case
// only, another separator, a trailing comma; white space other than the space
// around a name and inside one, and characters that are no comma.
const FIXED = [
  '',
  ' ',
  ',',
  ' , ,, ',
  ',,,',
  'Explore',
  ' Explore ',
  'Explore,Explore',
  'Explore, explore',
  ' Explore , Explore,, Plan ',
  'my agent',
  'general-purpose',
  'Explore;Plan',
  'Explore Plan',
  'Plan,',
  '__proto__, toString',
  'Explore,\tPlan',
  '\u00a0Explore\u00a0,\u3000Plan\u3000',
  'Explore\r\n,Plan\n',
  '\ufeffExplore\u2028',
  'Explore\nPlan',
  'Explore\tPlan',
  'Explore\u3001Plan',
  '\t,\n, \u3000 ,',
] as const

/** the comma, each kind of white space and each character that is no comma: a wrong reading would split at them */
const WRONG_SEPARATORS = new RegExp(`[,${[...WHITE_SPACE, ...NOT_COMMAS].join('')}]`)

/**
 * the types of the helpers listed for a text: every piece as written, trimmed, trimmed of the space alone, in
 * another case, the pieces of other separators, and others
 */
function typesFor(text: string): string[] {
  const types = new Set<string>(['general-purpose', 'Explore', 'unnamed-type', ''])
  for (const piece of text.split(/[,; ]/)) types.add(piece)
  for (const piece of text.split(WRONG_SEPARATORS)) {
    types.add(piece)
    types.add(piece.trim())
  }
  for (const piece of text.split(',')) {
    const name = piece.trim()
    types.add(piece)
    types.add(name)
    types.add(name.toUpperCase())
    types.add(name.toLowerCase())
    types.add(piece.replace(/^ +| +$/g, ''))
  }
  return [...types].sort()
}

const random = seeded(SEED)
const cases: { name: string; text: string }[] = [
  ...FIXED.map((text, i) => ({ name: `fixed case ${i}`, text })),
  ...Array.from({ length: GENERATED }, (_, i) => ({ name: `seed ${SEED}, case ${i} of ${GENERATED}`, text: widerOptionText(random) })),
]

for (const { name, text } of cases) {
  test(`the option ${JSON.stringify(text)} (${name}): general-purpose and exactly the names of the rule are pinged`, { options: { agentTypes: text } }, async ($, on) => {
    const types = typesFor(text)
    const ids = types.map((_, i) => `helper-${String(i).padStart(2, '0')}`)
    const w = await session($, on, { agents: types.map((type, i) => row(ids[i]!, { type })) })
    await at(w, 275 * SECOND - 1)

    const listed = ['general-purpose', ...optionNames(text)]
    const eligible = ids.filter((_, i) => listed.includes(types[i]!))
    const held = ids.flatMap((id, i) => (listed.includes(types[i]!) ? [] : [[id, T0, types[i]]]))
    const context = `types ${JSON.stringify(types)}, listed ${JSON.stringify(listed)}`
    // three slots: the first eligible helpers by id are pinged, the rest wait for a slot
    expect(w.spawns.map(one => one.parentAgentId), context).toEqual(eligible.slice(0, 3))
    const lines = logLines(w)
    const skipped = lines.filter(line => line.event === 'skip' && line.reason === 'no-slot').map(line => line.helper)
    expect(skipped, context).toEqual(eligible.slice(3))
    const stops = lines.filter(line => line.event === 'stop').map(line => [line.helper, line.gen, line.agentType])
    expect(stops, context).toEqual(held)
    expect(lines.filter(line => line.event === 'stop').every(line => line.reason === 'agent-type')).toBe(true)
  })
}

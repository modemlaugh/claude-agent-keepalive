// the option agentTypes, read by the wiring: docs/design.md, "Agent types".
// each test loads the plugin with one option text, given through the test's
// `options` as the value stored in settings, and lists one helper of each
// type the text could mean; the helpers pinged are exactly those of
// general-purpose and of the names the design's rule gives (optionNames,
// the reference model). the texts are fixed ones and ones generated from a
// fixed seed; each test's name carries its seed, its case and its text.
import { expect, test } from 'claude-code/testing'
import { seeded } from './core-fixtures'
import { SECOND, T0, at, logLines, optionNames, optionText, row, session } from './engine-harness'

const SEED = 0x6a7e_0028
const GENERATED = 30
// texts the rule must read in a given way: empty, of commas or spaces only,
// names with spaces around them and inside, repeats, names that differ by case
// only, another separator, a trailing comma.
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
] as const

/** the types of the helpers listed for a text: every piece as written, trimmed, in another case, the pieces of other separators, and others */
function typesFor(text: string): string[] {
  const types = new Set<string>(['general-purpose', 'Explore', 'unnamed-type', ''])
  for (const piece of text.split(/[,; ]/)) types.add(piece)
  for (const piece of text.split(',')) {
    const name = piece.trim()
    types.add(piece)
    types.add(name)
    types.add(name.toUpperCase())
    types.add(name.toLowerCase())
  }
  return [...types].sort()
}

const random = seeded(SEED)
const cases: { name: string; text: string }[] = [
  ...FIXED.map((text, i) => ({ name: `fixed case ${i}`, text })),
  ...Array.from({ length: GENERATED }, (_, i) => ({ name: `seed ${SEED}, case ${i} of ${GENERATED}`, text: optionText(random) })),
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

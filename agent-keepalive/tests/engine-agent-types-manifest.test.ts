// the manifest's userConfig field: docs/design.md, "Agent types" (the option
// agentTypes: type string, default "", not required, not sensitive, its title
// and its description). a test cannot read the manifest itself: the kit loads
// only code, and a test imports only its own files and "claude-code". what
// the kit does show is its load: it checks the test's options against the
// manifest's userConfig, as a load checks the values stored in settings, and
// refuses a value that does not fit, naming the field by its title. so these
// tests pin the field's name, its type, its title and that it is not
// required. the default, the description and the sensitive flag change
// nothing the kit shows.
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PluginOptions } from 'claude-code'

const TITLE = 'Agent types to keep warm'

/** the session's start, with the engine beneath answering it: the load's refusal, or '' when the plugin loaded */
async function load($: Engine, on: On): Promise<string> {
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  try {
    await $.session.start({ cwd: '/projects/demo', surface: 'terminal', isInteractive: true })
    return ''
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

// values that are not a string: the field agentTypes is a string field, so
// the load refuses each, and names the field by its title
const NOT_STRINGS: [string, PluginOptions[string]][] = [
  ['a number', 5],
  ['a boolean', true],
  ['a list', ['Explore']],
]

for (const [kind, value] of NOT_STRINGS) {
  test(`the option agentTypes as ${kind}: the plugin does not load, and the refusal names the string field "${TITLE}"`, { options: { agentTypes: value } }, async ($, on) => {
    const refusal = await load($, on)
    expect(refusal).toContain(TITLE)
    expect(refusal).toContain('must be a string')
  })
}

test('the option agentTypes as a text: the plugin loads', { options: { agentTypes: 'Explore, Plan' } }, async ($, on) => {
  expect(await load($, on)).toBe('')
})

test('the option agentTypes empty: the plugin loads (the field is not required)', { options: { agentTypes: '' } }, async ($, on) => {
  expect(await load($, on)).toBe('')
})

test('no options: the plugin loads (the field is not required)', async ($, on) => {
  expect(await load($, on)).toBe('')
})

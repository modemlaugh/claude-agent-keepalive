// rule 6 holds every helper, whatever the shape of its row: docs/design.md,
// "Terms" (a helper is any agent in the list that is not a ping: a subagent
// or a teammate), "Eligibility" (rule 6, the type from AgentInfo.type) and
// "The log" (a stop line carries the helper's tool call in progress). each
// test loads the plugin with one option and lists helpers of every kind of
// row: a subagent or a teammate, running or waiting, top-level or nested,
// spawned by the model or by another plugin, with a tool call in progress or
// none, with an effort or none, a waiting subagent's task stored as running
// or as completed (as the engine stores one that ended its turn), each of
// general-purpose, of a listed type or of another type. the cases are
// generated from a fixed seed; each test's name carries its seed and its
// case.
import { expect, test } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'
import { seeded } from './core-fixtures'
import type { Random } from './core-fixtures'
import { LONG, SECOND, T0, at, logLines, pingOf, row, runPing, session, statusLine, toolCall } from './engine-harness'

const SEED = 0x6a7e_05a9
const CASES = 16

const LISTABLE = ['Explore', 'Plan', 'code-reviewer'] as const
// types no option of these tests names: the type of a teammate spawned as
// none, and listed names in another case
const UNLISTED = ['teammate', 'explore', 'PLAN', 'statusline-setup'] as const

type Shape = {
  id: string
  type: string
  kind: AgentInfo['kind']
  status: 'running' | 'waiting'
  nesting: 'top-level' | 'under a parent outside the list' | 'under a helper'
  spawnedBy?: string
  tool?: { command: string; timeout?: number; run_in_background?: boolean }
  effort: 'high' | 'low' | null
  /** a waiting subagent's task as the engine stores it once its turn ended */
  taskCompleted: boolean
}

type Case = { name: string; option: string; listed: string[]; helpers: Shape[] }

function makeCase(r: Random, index: number): Case {
  const names = LISTABLE.filter(() => r.chance(0.5))
  const listed = ['general-purpose', ...names]
  const n = 4 + r.int(5)
  const helpers: Shape[] = []
  for (let i = 0; i < n; i++) {
    const roll = r.next()
    const type = roll < 0.25 ? 'general-purpose' : roll < 0.45 && names.length > 0 ? r.pick(names) : r.pick([...UNLISTED, ...LISTABLE.filter(name => !names.includes(name))])
    const shape: Shape = {
      id: `helper-${String(i).padStart(2, '0')}`,
      type,
      kind: r.chance(0.5) ? 'local_agent' : 'in_process_teammate',
      status: r.chance(0.5) ? 'running' : 'waiting',
      // the first helper is top-level, so a helper nested under a helper has one to be under
      nesting: i === 0 ? 'top-level' : r.pick(['top-level', 'under a parent outside the list', 'under a helper'] as const),
      effort: r.pick(['high', 'low', null] as const),
      taskCompleted: false,
    }
    shape.taskCompleted = shape.kind === 'local_agent' && shape.status === 'waiting' && r.chance(0.5)
    if (r.chance(0.3)) shape.spawnedBy = 'other-plugin'
    if (r.chance(0.35)) {
      shape.tool = { command: 'make test' }
      if (r.chance(0.6)) shape.tool.timeout = r.pick([120_000, 600_000])
      if (r.chance(0.6)) shape.tool.run_in_background = r.chance(0.5)
    }
    helpers.push(shape)
  }
  return { name: `seed ${SEED}, case ${index} of ${CASES}`, option: names.join(', '), listed, helpers }
}

function rowOf(h: Shape): AgentInfo {
  const parentId = h.nesting === 'under a parent outside the list' ? 'outside-the-list' : h.nesting === 'under a helper' ? 'helper-00' : undefined
  return row(h.id, {
    type: h.type,
    kind: h.kind,
    status: h.status,
    effort: h.effort,
    ...(h.taskCompleted ? { taskStatus: 'completed' as const } : {}),
    ...(parentId === undefined ? {} : { parentId }),
    ...(h.spawnedBy === undefined ? {} : { spawnedBy: h.spawnedBy }),
    ...(h.kind === 'in_process_teammate' ? { teammateId: `${h.id}@team-1`, name: h.id } : {}),
  })
}

/** the names of a helper's kind of row, on its side of rule 6 */
function kindsOf(h: Shape, held: boolean): string[] {
  const side = held ? 'held' : 'listed'
  return [
    h.kind === 'local_agent' ? 'a subagent' : 'a teammate',
    h.status,
    h.nesting,
    h.spawnedBy === undefined ? 'spawned by the model' : 'spawned by another plugin',
    h.tool === undefined ? 'no tool in progress' : 'a tool in progress',
    h.effort === null ? 'no effort' : 'an effort',
    h.taskCompleted ? 'a waiting subagent stored as completed' : 'a task stored as running',
  ].map(kind => `${side}: ${kind}`)
}

const random = seeded(SEED)
const cases = Array.from({ length: CASES }, (_, i) => makeCase(random, i))

for (const c of cases) {
  test(`helpers of every kind of row under the option ${JSON.stringify(c.option)} (${c.name}): general-purpose and the listed types are pinged, every other one logs agent-type with its tool in progress`, { timeoutMs: LONG, options: { agentTypes: c.option } }, async ($, on) => {
    const w = await session($, on, { agents: c.helpers.map(rowOf) })
    // the tool calls in progress, held by the engine while they run
    const open: (() => void)[] = []
    const running: Promise<unknown>[] = []
    for (const h of c.helpers) {
      if (h.tool === undefined) continue
      w.gates.set(h.id, new Promise<void>(resolve => open.push(resolve)))
      running.push(toolCall($, h.id, { tool: 'Bash', ...h.tool }))
    }
    try {
      await w.clock.settle()
      await at(w, 275 * SECOND - 1)

      const held = c.helpers.filter(h => !c.listed.includes(h.type))
      const eligible = c.helpers.filter(h => c.listed.includes(h.type)).map(h => h.id)
      const context = JSON.stringify(c)
      // three slots: the first eligible helpers by id are pinged, the rest wait for a slot
      expect(w.spawns.map(one => one.parentAgentId), context).toEqual(eligible.slice(0, 3))
      const lines = logLines(w)
      expect(lines.filter(line => line.event === 'skip' && line.reason === 'no-slot').map(line => line.helper), context).toEqual(eligible.slice(3))
      const stops = lines.filter(line => line.event === 'stop')
      expect(
        stops.map(line => [line.helper, line.reason, line.gen, line.agentType, line.spent, line.pendingTool, line.pendingTimeoutMs, line.pendingBackground]),
        context,
      ).toEqual(
        held.map(h => [h.id, 'agent-type', T0, h.type, 0, h.tool === undefined ? undefined : 'Bash', h.tool?.timeout, h.tool?.run_in_background]),
      )
    } finally {
      // the tool calls end before the test does, whatever it found
      for (const resolve of open) resolve()
      await Promise.allSettled(running)
    }
  })
}

test(`the generated cases cover every kind of row on each side of rule 6 (seed ${SEED}, ${CASES} cases)`, () => {
  const seen = new Set<string>()
  for (const c of cases) for (const h of c.helpers) for (const kind of kindsOf(h, !c.listed.includes(h.type))) seen.add(kind)
  const kinds = [
    'a subagent',
    'a teammate',
    'running',
    'waiting',
    'top-level',
    'under a parent outside the list',
    'under a helper',
    'spawned by the model',
    'spawned by another plugin',
    'no tool in progress',
    'a tool in progress',
    'no effort',
    'an effort',
    'a waiting subagent stored as completed',
    'a task stored as running',
  ]
  const all = ['held', 'listed'].flatMap(side => kinds.map(kind => `${side}: ${kind}`))
  expect(all.filter(kind => !seen.has(kind))).toEqual([])
})

// the status line counts a warm helper of each listed name, whatever the name:
// outside ASCII, with a space inside, an object's property name
test('the status line counts warm helpers of every listed name, and no helper of another type', { timeoutMs: LONG, options: { agentTypes: 'Ébauche, my agent, エージェント, __proto__' } }, async ($, on) => {
  const types = ['Ébauche', 'my agent', 'エージェント', '__proto__', 'ébauche', 'constructor']
  const w = await session($, on, {
    agents: types.map((type, i) => row(`helper-${i}`, { type, kind: i % 2 === 0 ? 'local_agent' : 'in_process_teammate', status: i < 3 ? 'running' : 'waiting' })),
  })
  // the first three by id launch at the ping time; the fourth waits for a slot, and launches once one is free
  await at(w, 275 * SECOND - 1)
  expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-0', 'helper-1', 'helper-2'])
  for (const id of ['helper-0', 'helper-1', 'helper-2']) await runPing($, w, pingOf(w, id), 0)
  await w.clock.advance(5 * SECOND)
  expect(w.spawns.map(one => one.parentAgentId)).toEqual(['helper-0', 'helper-1', 'helper-2', 'helper-3'])
  await runPing($, w, pingOf(w, 'helper-3'), 0)
  await w.clock.advance(5 * SECOND)
  expect(await statusLine($, w, 'base')).toBe('base ☀️4')
  expect(logLines(w).filter(line => line.reason === 'agent-type').map(line => line.helper)).toEqual(['helper-4', 'helper-5'])
})

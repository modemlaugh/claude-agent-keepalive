// lists that the core resumes with its state ($.state): a resumed
// `unsharedMarked` that is not a list of strings counts as empty
// (docs/design.md, Calibration, "Unshared agent types"): the tick reads it as
// empty, logs a line for each type marked now and goes on pinging. A resumed
// `calibration.unshared` that holds a malformed list, entry or observation
// can reach a ping's result before the first tick merges it (the store read
// at the start failed): the result still counts, and a malformed part is left
// out, as the merge leaves it out.
import { test, expect } from 'claude-code/testing'
import { initialState, tick, launched, stepStarted, stepFinished } from '../hooks/core'
import type { AgentView, CoreState, LogRecord } from '../hooks/core'
import { calibration, config, helper, T0, DUE, REUSED, REWRITTEN } from './core-fixtures'

const cfg = config()
const A = '/projects/app'
const typed = (id: string, at: number, type = 'x'): AgentView => ({ ...helper(id, at), type })
const run = (s: CoreState, now: number, agents: AgentView[], project?: string) => tick(s, { now, agents, depthLimit: 5, config: cfg, project })
const typeLines = (logs: readonly LogRecord[]) => logs.filter(l => l.event === 'calibrate' && (l.agentType !== undefined || l.reason === 'unshared' || l.reason === 'unshared-end'))

// a resumed unsharedMarked that is not a list of strings counts as empty
const MARKED = { project: A, type: 'x', seen: [{ id: 'a', at: T0, zero: true }, { id: 'b', at: T0, zero: true }] }
for (const bad of [{}, 7, true, 'x', [1], ['x', 2], [null], { 0: 'x', length: 1 }, [['x']]] as unknown[]) {
  test(`a resumed unsharedMarked of ${JSON.stringify(bad)} counts as empty: the tick logs each marked type and still pings`, () => {
    const s = { ...initialState('s', calibration({ unshared: [MARKED] })), project: A, unsharedMarked: bad } as unknown as CoreState
    const t = run(s, T0 + DUE, [typed('h', T0, 'other')], A)
    expect(typeLines(t.logs).map(l => [l.agentType, l.reason, l.at])).toEqual([['x', 'unshared', T0 + DUE]])
    expect(t.state.unsharedMarked).toEqual(['x'])
    expect(t.launches.map(l => l.helperId)).toEqual(['h'])
  })
}

for (const [good, lines] of [[['x'], []], [[], [['x', 'unshared']]], [['w', 'x'], [['w', 'unshared-end']]]] as const) {
  test(`a resumed unsharedMarked of ${JSON.stringify(good)} is kept`, () => {
    const s = { ...initialState('s', calibration({ unshared: [MARKED] })), project: A, unsharedMarked: [...good] }
    const t = run(s, T0 + DUE, [typed('h', T0, 'other')], A)
    expect(typeLines(t.logs).map(l => [l.agentType, l.reason])).toEqual(lines.map(l => [...l]))
    expect(t.state.unsharedMarked).toEqual(['x'])
    expect(t.launches.map(l => l.helperId)).toEqual(['h'])
  })
}

/** a ping of helper h (type x) launched in A, its calibration list then set to `list`, its first step's result `usage` */
function resultWith(list: unknown, usage = REUSED) {
  const t = run(initialState('s', calibration()), T0 + DUE, [typed('h', T0)], A)
  let s = launched(t.state, { key: t.launches[0]!.key, pingId: 'p', at: T0 + DUE, config: cfg }).state
  s = { ...s, calibration: { ...s.calibration, unshared: list as never } }
  s = stepStarted(s, { pingId: 'p', index: 0, at: T0 + DUE + 1000 }).state
  return stepFinished(s, { pingId: 'p', index: 0, at: T0 + DUE + 2000, usage, serverToolUses: 0, config: cfg })
}
const P = (zero: boolean) => ({ project: A, type: 'x', seen: [{ id: 'p', at: T0 + DUE + 2000, zero }] })
const GOOD = { project: '/projects/b', type: 'y', seen: [{ id: 'g', at: T0, zero: true }] }

for (const [bad, kept] of [
  [{}, []], [7, []], ['x', []],
  [[null], []], [[GOOD, undefined], [GOOD]], [[3, GOOD], [GOOD]],
  [[{ project: A, type: 'x', seen: null }], []], [[{ project: A, type: 'x', seen: 'ab' }], []], [[{ project: A, type: 'x', seen: {} }], []],
  [[{ project: A, type: 'x', seen: [null, { id: 'q', at: T0, zero: true }] }, GOOD], [GOOD, { project: A, type: 'x', seen: [{ id: 'q', at: T0, zero: true }] }]],
  [[{ project: 7, type: 'x', seen: [] }, GOOD], [GOOD]],
] as [unknown, object[]][]) {
  for (const usage of [REUSED, REWRITTEN]) {
    test(`a resumed calibration list ${JSON.stringify(bad)}: a ${usage === REUSED ? 'reused' : 'zero-read'} result still counts, and the malformed parts are left out`, () => {
      const r = resultWith(bad, usage)
      expect(r.logs.filter(l => l.event === 'ping').map(l => l.outcome)).toEqual([usage === REUSED ? 'reused' : 'rewritten'])
      const mine = (kept as { project: string; type: string; seen: object[] }[]).find(e => e.project === A && e.type === 'x')
      const entry = mine === undefined ? P(usage === REWRITTEN) : { ...mine, seen: [...mine.seen, ...P(usage === REWRITTEN).seen] }
      const others = kept.filter(e => e !== mine)
      expect(r.state.calibration.unshared).toEqual([...others, entry].sort((a, b) => ((a as typeof GOOD).project < (b as typeof GOOD).project ? -1 : 1)))
    })
  }
}

test('a well-formed calibration list reaches the result as it is', () => {
  const list = [GOOD, { project: A, type: 'w', seen: [] }, { project: A, type: 'x', seen: [{ id: 'q', at: T0, zero: true }] }]
  const r = resultWith(list, REWRITTEN)
  expect(r.state.calibration.unshared).toEqual([GOOD, { project: A, type: 'w', seen: [] }, { project: A, type: 'x', seen: [{ id: 'q', at: T0, zero: true }, { id: 'p', at: T0 + DUE + 2000, zero: true }] }].sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : a.type < b.type ? -1 : 1)))
})

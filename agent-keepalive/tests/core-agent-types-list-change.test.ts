// a list of agent types that changes in the middle of a generation: docs/design.md, "Agent types" (a change of the
// option reloads the hooks module, the next tick uses the new list, and a ping in flight goes on as before),
// "Eligibility" (rules 4 to 6 are checked in order for each helper before its ping time, the first that fails
// decides, and each logs one stop line per generation) and "The log" (a stop line carries the generation's `spent`
// and the helper's tool call in progress).
//
// each case takes one helper, the subject, to a state of its generation under the list before the change: no ping
// yet, a ping in flight (its launch not answered yet, answered, or measured), a ping done, each mark, each permanent
// mark, a back-off; or held by rule 6 already. then the tick runs under the list after the change, and beside it the
// same tick under the old list: what the change does not decide (the pings in flight, their lines) must come out
// the same. the cases are generated from a fixed seed; a failure names its seed, its case and the case itself.
import { describe, expect, test } from 'claude-code/testing'
import { launchFailed, launched, warmCount } from '../hooks/core'
import type { AgentView, Config, CoreState, LogRecord } from '../hooks/core'
import {
  AGENT_TYPE_NAMES,
  ALL_SHAPE_KINDS,
  DUE,
  MODEL,
  OTHER_MODEL,
  PARTLY_LARGE,
  REUSED,
  T0,
  UNCACHED,
  agentTypeLine,
  agentTypeList,
  end,
  forCases,
  fresh,
  helper,
  isHeldByType,
  lines,
  measure,
  ofHelper,
  rowShapeOf,
  shapeKinds,
  tickAt,
  withTypes,
} from './core-fixtures'
import type { Random, RowShape, Run } from './core-fixtures'

const STATES = [
  'before the ping time',
  'held before',
  'launch not answered',
  'in flight',
  'in flight, measured',
  'pinged, warm',
  'mark suspended',
  'mark cold',
  'mark exhausted',
  'permanent server-tools',
  'permanent unforkable',
  'back-off',
] as const
type State = (typeof STATES)[number]

/**
 * the subject's `spent` in its generation when the list changes, by the design's weighted cost: REUSED is
 * 1000 + 99000 * 0.05 + 10 * 5 = 6000; PARTLY_LARGE is 10000 + 1.25 * 10000 + 80000 * 0.05 + 10 * 5 = 26550; UNCACHED
 * is 100000 + 10 * 5 = 100050, and two of them 200100, which reaches the give-up point (1.25 - 0.05) * 100000.
 */
const SPENT: Record<State, number> = {
  'before the ping time': 0,
  'held before': 0,
  'launch not answered': 0,
  'in flight': 0,
  'in flight, measured': 6_000,
  'pinged, warm': 6_000,
  'mark suspended': 26_550,
  'mark cold': 0,
  'mark exhausted': 200_100,
  'permanent server-tools': 6_000,
  'permanent unforkable': 0,
  'back-off': 0,
}

const PERMANENT: Partial<Record<State, string>> = { 'permanent server-tools': 'server-tools', 'permanent unforkable': 'unforkable' }

const SUBJECT = 'helper-s'
const PARENT = 'helper-p'
const OTHER_NAMES = AGENT_TYPE_NAMES.filter(name => name !== 'general-purpose')

type Case = {
  state: State
  /** the subject's type; none: no type in its row */
  type?: string
  /** the list up to the change, and from it */
  before: string[]
  after: string[]
  /** the subject's row; its tool call in progress shows from the change on */
  shape: RowShape
  model: string
}

function make(r: Random): Case {
  const state = r.pick(STATES)
  const roll = r.next()
  // general-purpose is in every list the wiring gives: a subject of that type, or of none, is never held
  let type: string | undefined = roll < 0.12 ? undefined : roll < 0.22 ? 'general-purpose' : r.pick(OTHER_NAMES)
  if (state === 'held before' && (type === undefined || type === 'general-purpose')) type = r.pick(OTHER_NAMES)
  const other = (list: string[]) => list.filter(name => type === 'general-purpose' || name !== type)
  const before = other(agentTypeList(r))
  if (type !== undefined && state !== 'held before') before.push(type)
  const after = other(agentTypeList(r))
  if (type !== undefined && r.chance(0.4)) after.push(type)
  return { state, ...(type === undefined ? {} : { type }), before, after, shape: rowShapeOf(r), model: r.pick([MODEL, OTHER_MODEL]) }
}

/** the rows at `at` (the subject's lastRequest), its tool in progress when `withTool` */
function rows(c: Case, at: number, withTool: boolean): AgentView[] {
  const nested = c.shape.nesting === 'under a helper' ? PARENT : c.shape.nesting === 'under a parent outside the list' ? 'outside-the-list' : undefined
  const subject = helper(SUBJECT, at, {
    kind: c.shape.kind,
    status: c.shape.status,
    model: c.model,
    ...(c.type === undefined ? {} : { type: c.type }),
    ...(nested === undefined ? {} : { parentId: nested }),
    ...(withTool && c.shape.pendingTool !== undefined ? { pendingTool: c.shape.pendingTool } : {}),
  })
  // the parent waits on the one-hour cache: rules 1 to 3 leave it silent, and it is never pinged
  return nested === PARENT ? [helper(PARENT, at, { type: 'general-purpose', ttl: '1h' }), subject] : [subject]
}

type Reached = { state: CoreState; at: number; ping?: { key: string; pingId?: string } }

/** the subject in its state, under `cfg` (the list before the change), and the time of the change */
function reach(c: Case, cfg: Config): Reached {
  const quiet = rows(c, T0, false)
  const t0 = tickAt(fresh(undefined, cfg), T0 + 1_000, quiet, cfg)
  let s = t0.state
  const launchAt = (now: number): { key: string; state: CoreState } => {
    const t = tickAt(s, now, quiet, cfg)
    expect(t.launches.map(l => l.helperId), `the launch at ${now}`).toEqual([SUBJECT])
    return { key: t.launches[0]!.key, state: t.state }
  }
  const take = (run: Run) => {
    s = run.state
  }
  switch (c.state) {
    case 'before the ping time':
    case 'held before':
      return { state: s, at: T0 + 100_000 }
    case 'mark cold': {
      // past the latest ping time with no ping: the generation is marked cold
      const t = tickAt(s, T0 + 290_000, quiet, cfg)
      expect(lines(t.logs, 'stop', 'cold')).toHaveLength(1)
      return { state: t.state, at: T0 + 295_000 }
    }
    case 'mark exhausted': {
      // two uncached pings spend past the give-up point; the next tick marks the generation exhausted
      for (const [i, now] of [T0 + DUE, T0 + DUE + 5_000].entries()) {
        const l = launchAt(now)
        s = launched(l.state, { key: l.key, pingId: `ping-${i + 1}`, at: now, config: cfg }).state
        take(measure(s, `ping-${i + 1}`, now + 1_000, UNCACHED, cfg))
        take(end(s, `ping-${i + 1}`, now + 3_000, cfg))
      }
      const t = tickAt(s, T0 + DUE + 10_000, quiet, cfg)
      expect(lines(t.logs, 'stop', 'exhausted')).toHaveLength(1)
      return { state: t.state, at: T0 + DUE + 15_000 }
    }
    case 'permanent unforkable':
    case 'back-off': {
      // the launch is refused: a back-off, and with maxLaunchFailures 1 the permanent mark
      const l = launchAt(T0 + DUE)
      s = launchFailed(l.state, { key: l.key, reason: 'launch-denied', at: T0 + DUE, config: cfg }).state
      return { state: s, at: T0 + DUE + 5_000 }
    }
    default:
      break
  }
  const l = launchAt(T0 + DUE)
  s = l.state
  if (c.state === 'launch not answered') return { state: s, at: T0 + DUE + 5_000, ping: { key: l.key } }
  s = launched(s, { key: l.key, pingId: 'ping-1', at: T0 + DUE, config: cfg }).state
  if (c.state === 'in flight') return { state: s, at: T0 + DUE + 5_000, ping: { key: l.key, pingId: 'ping-1' } }
  const usage = c.state === 'mark suspended' ? PARTLY_LARGE : REUSED
  take(measure(s, 'ping-1', T0 + DUE + 1_000, usage, cfg, c.state === 'permanent server-tools' ? 1 : 0))
  if (c.state === 'in flight, measured') return { state: s, at: T0 + DUE + 5_000, ping: { key: l.key, pingId: 'ping-1' } }
  take(end(s, 'ping-1', T0 + DUE + 3_000, cfg))
  return { state: s, at: T0 + DUE + 5_000 }
}

/** the rest of a ping in flight at the change: its launch answered, its first step measured, its end */
function goOn(state: CoreState, ping: NonNullable<Reached['ping']>, at: number, cfg: Config): Run {
  let s = state
  const logs: LogRecord[] = []
  const pingId = ping.pingId ?? 'ping-1'
  if (ping.pingId === undefined) s = launched(s, { key: ping.key, pingId, at: at + 500, config: cfg }).state
  if (!Object.values(s.pings).some(p => p.measured)) {
    const m = measure(s, pingId, at + 1_000, REUSED, cfg)
    s = m.state
    logs.push(...m.logs)
  }
  const e = end(s, pingId, at + 3_000, cfg)
  return { state: e.state, logs: [...logs, ...e.logs] }
}

const subjectPings = (state: CoreState) => Object.values(state.pings).filter(p => p.helperId === SUBJECT)

describe('Rule 6 when the list changes in the middle of a generation (generated)', () => {
  const SEED = 0x6a7e_0c4a
  const COUNT = 600

  test(`the next tick holds the subject by the new list, in each state of its generation, before the ping time's gate; its one line carries its spent and its tool in progress; a ping in flight goes on as before; one the new list names is pinged (seed ${SEED}, ${COUNT} cases)`, () => {
    const seen = new Set<string>()
    forCases(SEED, COUNT, make, c => {
      const base: Partial<Config> = { maxInFlight: 10, maxLaunchFailures: c.state === 'permanent unforkable' ? 1 : 2 }
      const cfgBefore = withTypes(c.before, base)
      const cfgAfter = withTypes(c.after, base)
      const heldAfter = isHeldByType(c.after, c.type)
      const side = heldAfter ? 'held after' : 'listed after'
      seen.add(`${c.state}: ${side}`)
      if (c.type === undefined) seen.add('no type')
      if (heldAfter) for (const kind of shapeKinds(c.shape)) seen.add(`held after: ${kind}`)

      const reached = reach(c, cfgBefore)
      const now = reached.at
      const agents = rows(c, T0, true)
      const tAfter = tickAt(reached.state, now, agents, cfgAfter)
      const tBefore = tickAt(reached.state, now, agents, cfgBefore)

      // the subject's lines at the change: the first rule of 4 to 6 that fails decides, once per generation
      const mine = ofHelper(tAfter.logs, SUBJECT)
      const permanent = PERMANENT[c.state]
      if (permanent !== undefined) {
        expect(mine.map(line => [line.event, line.reason])).toEqual([['stop', permanent]])
      } else if (heldAfter) {
        const expected = c.state === 'held before' ? [] : [agentTypeLine({ id: SUBJECT, at: now, gen: T0, agentType: c.type!, spent: SPENT[c.state], model: c.model, tool: c.shape.pendingTool })]
        expect(mine, 'the line of rule 6').toEqual(expected)
      } else {
        expect(lines(mine, 'stop', 'agent-type')).toEqual([])
        expect(mine, 'a subject the new list holds not: its lines as under the old list').toEqual(ofHelper(tBefore.logs, SUBJECT))
        expect(tAfter.launches).toEqual(tBefore.launches)
      }
      if (heldAfter) expect(tAfter.launches).toEqual([])

      // a ping in flight goes on as before: the change keeps it, and stops nothing
      expect(subjectPings(tAfter.state), 'the pings in flight').toEqual(subjectPings(reached.state))
      expect(tAfter.state.pings).toEqual(tBefore.state.pings)
      expect(tAfter.stops).toEqual(tBefore.stops)

      // the status line: a warm subject is counted unless the new list holds it
      const warmBefore = warmCount(tAfter.state, { now: now + 1_000, agents, config: cfgBefore })
      expect(warmCount(tAfter.state, { now: now + 1_000, agents, config: cfgAfter })).toBe(heldAfter ? 0 : warmBefore)
      if (warmBefore > 0) seen.add(`warm: ${side}`)

      // the next tick, the ping still in flight: a held subject gets no ping and no second line; the ping is kept
      const next = now + 5_000
      const tAfter2 = tickAt(tAfter.state, next, agents, cfgAfter)
      const tBefore2 = tickAt(tBefore.state, next, agents, cfgBefore)
      expect(tAfter2.state.pings).toEqual(tBefore2.state.pings)
      if (heldAfter) {
        expect(tAfter2.launches).toEqual([])
        expect(ofHelper(tAfter2.logs, SUBJECT).filter(line => line.event === 'stop'), 'the stop lines at the next tick').toEqual([])
      }

      // a subject the new list names, with no ping and no mark yet, is pinged at its ping time: held by the old list
      // or not
      if (!heldAfter && (c.state === 'before the ping time' || c.state === 'held before')) {
        const t = tickAt(tAfter2.state, T0 + DUE, agents, cfgAfter)
        expect(t.launches.map(l => l.helperId), 'the launches at the ping time').toEqual([SUBJECT])
        seen.add(`pinged at its ping time: ${c.state}`)
      }

      // the rest of the ping in flight: its lines as they would have been under the old list
      let state = tAfter2.state
      if (reached.ping !== undefined) {
        const onAfter = goOn(tAfter2.state, reached.ping, next, cfgAfter)
        const onBefore = goOn(tBefore2.state, reached.ping, next, cfgBefore)
        expect(onAfter.logs, 'the lines of the ping in flight').toEqual(onBefore.logs)
        if (c.state !== 'in flight, measured') expect(lines(onAfter.logs, 'ping').map(line => line.outcome)).toEqual(['reused'])
        expect(subjectPings(onAfter.state)).toEqual([])
        state = onAfter.state
      }
      if (!heldAfter) return

      // held: no ping, and no second line, for the rest of the generation
      for (const later of [next + 10_000, T0 + 560_000]) {
        const t = tickAt(state, later, agents, cfgAfter)
        expect(t.launches, `the launches at ${later}`).toEqual([])
        expect(ofHelper(t.logs, SUBJECT).filter(line => line.event === 'stop'), `the stop lines at ${later}`).toEqual([])
        state = t.state
      }

      // a new generation: its line again, with the new generation's spent
      const T1 = T0 + 600_000
      const t = tickAt(state, T1 + 1_000, rows(c, T1, true), cfgAfter)
      expect(t.launches).toEqual([])
      const again = ofHelper(t.logs, SUBJECT).filter(line => line.event === 'stop')
      if (permanent !== undefined) expect(again.map(line => line.reason)).toEqual([permanent])
      else expect(again).toEqual([agentTypeLine({ id: SUBJECT, at: T1 + 1_000, gen: T1, agentType: c.type!, model: c.model, tool: c.shape.pendingTool })])
    })
    // the cases cover each state on each side of the new list, a warm subject on each side, and each kind of row held
    const kinds = [
      ...STATES.flatMap(state => [`${state}: held after`, `${state}: listed after`]),
      'no type',
      'warm: held after',
      'warm: listed after',
      'pinged at its ping time: before the ping time',
      'pinged at its ping time: held before',
      ...ALL_SHAPE_KINDS.map(kind => `held after: ${kind}`),
    ]
    expect(kinds.filter(kind => !seen.has(kind))).toEqual([])
  })
})

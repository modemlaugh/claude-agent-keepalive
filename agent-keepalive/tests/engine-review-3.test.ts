import { expect, test } from 'claude-code/testing'
import { REUSED, SECOND, SESSION, T0, acrossReload, at, coreState, logLines, report, row, session, step } from './engine-harness'
const HELD = 'agent-keepalive/held/'
function hand(w: any, events: any[], passed = ['ping-1']) {
  const read = w.state.get(HELD)
  const value = JSON.parse(JSON.stringify(read?.value ?? {session: SESSION, agents:{}}))
  value.agents['ping-1'] = [...(value.agents['ping-1'] ?? []), ...events]
  value.passed = [...new Set([...(value.passed ?? []), ...passed])]
  w.state.set(HELD, {value, version:(read?.version ?? 0)+1})
}
const started = (s: number) => ({kind:'step', index:0, at:T0+s*SECOND})
const result = (s: number) => ({kind:'result', usage:REUSED, serverToolUses:0, at:T0+s*SECOND})

test('R3P1 handed passed id and ended ping must prevent another request before the next tick', async ($, on) => {
  const w = await session($, on, {agents:[row('helper-a')]})
  await at(w, 274*SECOND)
  hand(w, [started(271), result(272), {kind:'end',status:'completed',at:T0+273*SECOND}])
  const stream = $.turn.step({turnId:'another-turn',index:0,model:'claude-opus-5-5',effort:'medium',messageCount:2,agentId:'ping-1'})
  let item = await stream.next()
  while(!item.done) item = await stream.next()
  expect(w.steps.filter(s => s.agentId === 'ping-1')).toHaveLength(0)
})

test('R3P2 result handed over during report commit must retain the real reused outcome', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents:[row('helper-a')]})
  await at(w, 274*SECOND)
  hand(w, [started(271)])
  let injected = false
  w.onStateSet = e => {
    if (injected || e.key !== 'core') return
    injected = true
    hand(w, [result(273)])
  }
  await report($, w, 'ping-1')
  w.onStateSet = undefined
  await at(w, 281*SECOND)
  expect(injected).toBe(true)
  expect(logLines(w).filter(l => l.event === 'ping').map(l => [l.outcome,l.reason ?? null])).toEqual([['reused',null]])
  expect((coreState(w) as any).helpers['helper-a'].warm).toBe(true)
})


test('C4 unmapped owned id reads handed passed evidence', async ($, on) => {
  const w = await session($, on, {agents:[row('helper-a'), row('orphan', {spawnedBy:'agent-keepalive', at:null})]})
  await at(w, 274*SECOND)
  hand(w, [], ['orphan'])
  await step($, 'orphan', 0)
  expect(w.steps.filter(s => s.agentId === 'orphan')).toHaveLength(0)
})

test('C4 simultaneous local index zero steps pass once (control)', async ($, on) => {
  const w = await session($, on, {agents:[row('helper-a')]})
  await at(w, 274*SECOND)
  await Promise.all([step($, 'ping-1', 0), step($, 'ping-1', 0), step($, 'ping-1', 0)])
  expect(w.steps.filter(s => s.agentId === 'ping-1')).toHaveLength(1)
})

test('C-r2-1 no-result report waits for next tick', async ($, on) => {
  const w = await session($, on, {agents:[row('helper-a')]})
  await at(w, 274*SECOND)
  await report($, w, 'ping-1')
  expect(logLines(w).filter(l => l.event === 'ping')).toHaveLength(0)
  await at(w, 275*SECOND)
  expect(logLines(w).filter(l => l.event === 'ping').map(l => l.reason)).toEqual(['ended-early'])
})

test('C-r2-1 measured report ends immediately (control)', async ($, on) => {
  const w = await session($, on, {agents:[row('helper-a')]})
  await at(w, 274*SECOND)
  await step($, 'ping-1', 0)
  await report($, w, 'ping-1')
  expect(Object.values((coreState(w) as any).pings)).toHaveLength(0)
})

acrossReload('C-r2-1 held report survives reload until next tick', {},
  async ($, on, kept) => {
    const w = await session($, on, {agents:[row('helper-a')], kept})
    await at(w, 274*SECOND)
    await report($, w, 'ping-1')
    expect(logLines(w).filter(l => l.event === 'ping')).toHaveLength(0)
    return w
  },
  async ($, on, kept) => {
    const w = await session($, on, {kept})
    expect(logLines(w).filter(l => l.event === 'ping')).toHaveLength(0)
    await w.clock.advance(5*SECOND)
    expect(logLines(w).filter(l => l.event === 'ping').map(l => l.reason)).toEqual(['ended-early'])
  })

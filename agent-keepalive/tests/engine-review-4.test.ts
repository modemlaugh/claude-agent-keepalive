import { expect, test } from 'claude-code/testing'
import { REUSED, SECOND, SESSION, T0, acrossReload, at, coreState, logLines, report, row, session, step, toolCall } from './engine-harness'

test('R4P1 a current-copy result must not overtake its held start and deferred end', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 8*SECOND, stepMs: 3*SECOND })
  await at(w, 276*SECOND)
  const pending = step($, 'ping-1', 0)
  await at(w, 276.5*SECOND)
  await report($, w, 'ping-1')
  await at(w, 279*SECOND)
  await pending
  await at(w, 281*SECOND)
  const lines = logLines(w).filter(l => l.event === 'ping')
  expect(lines.map(l => [l.outcome, l.reason ?? null])).toEqual([['failed', 'ended-early']])
  expect((coreState(w) as any).helpers['helper-a'].warm).toBe(false)
})

acrossReload('R4P2 a holder report refused during persistence keeps its tick deferral', {},
  async ($, on, kept) => {
    const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')], kept })
    await at(w, 274*SECOND)
    const heldKey = 'agent-keepalive/held/'
    const read = w.state.get(heldKey) ?? { value:{session:SESSION,agents:{}}, version:0 }
    const value = JSON.parse(JSON.stringify(read.value))
    value.agents['ping-1'] = [{kind:'step',index:0,at:T0+271*SECOND}]
    value.passed = ['ping-1']
    w.state.set(heldKey, { value, version:read.version+1 })
    let claimed = false
    w.onStateSet = e => {
      if (claimed || e.key !== 'core') return
      claimed = true
      const old = w.state.get('agent-keepalive/core/')!
      w.state.set('agent-keepalive/core/', {value:JSON.parse(JSON.stringify(old.value)), version:old.version+1})
    }
    await report($, w, 'ping-1')
    w.onStateSet = undefined
    expect(claimed).toBe(true)
    return w
  },
  async ($, on, kept) => {
    const w = await session($, on, { kept })
    const read = w.state.get('agent-keepalive/held/')!
    const value = JSON.parse(JSON.stringify(read.value))
    value.agents['ping-1'] = [...(value.agents['ping-1'] ?? []), {kind:'result',usage:REUSED,serverToolUses:0,at:T0+273*SECOND}]
    w.state.set('agent-keepalive/held/', {value,version:read.version+1})
    await at(w, 281*SECOND)
    expect(logLines(w).filter(l => l.event === 'ping').map(l => [l.outcome,l.reason ?? null])).toEqual([['reused',null]])
    expect((coreState(w) as any).helpers['helper-a'].warm).toBe(true)
  })

test('a handed no-result end read by a result hook waits for the tick', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')], stepMs: 3*SECOND })
  await at(w, 271*SECOND)
  const pending = step($, 'ping-1', 0)
  await at(w, 272*SECOND)
  const key = 'agent-keepalive/held/'
  const old = w.state.get(key) ?? { value: {session:SESSION,agents:{}}, version:0 }
  const value = JSON.parse(JSON.stringify(old.value))
  value.agents['ping-1'] = [{kind:'end',status:'completed',at:T0+273*SECOND}]
  w.state.set(key, {value,version:old.version+1})
  await at(w, 274*SECOND)
  await pending
  expect(logLines(w).filter(l => l.event === 'ping')).toEqual([])
  await at(w, 276*SECOND)
  expect(logLines(w).filter(l => l.event === 'ping').map(l => [l.outcome,l.reason])).toEqual([['failed','ended-early']])
})

test('a spawn answer holds an unmarked handed end until the tick', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')], spawnAnswerMs: 8*SECOND })
  await at(w, 276*SECOND)
  const key = 'agent-keepalive/held/'
  const old = w.state.get(key) ?? {value:{session:SESSION,agents:{}},version:0}
  const value = JSON.parse(JSON.stringify(old.value))
  value.agents['ping-1'] = [{kind:'end',status:'completed',at:T0+276*SECOND}]
  w.state.set(key,{value,version:old.version+1})
  // A hook reads the hand-over before the spawn's answer maps the id.
  await step($, 'ping-1', 0)
  await at(w, 279*SECOND)
  expect(logLines(w).filter(l => l.event === 'ping')).toEqual([])
  await at(w, 281*SECOND)
  expect(logLines(w).filter(l => l.event === 'ping').map(l => l.reason)).toEqual(['ended-early'])
})

test('held events still bound steps and refuse tools immediately', async ($, on) => {
  const w = await session($, on, { agents:[row('helper-a')], spawnAnswerMs:8*SECOND })
  await at(w, 276*SECOND)
  await report($, w, 'ping-1')
  await step($, 'ping-1', 0)
  await step($, 'ping-1', 1)
  await toolCall($, 'ping-1')
  expect(w.steps).toEqual([])
  expect(w.tools).toEqual([])
  expect(w.reports).toEqual([])
  expect(logLines(w).filter(l => l.event === 'ping')).toEqual([])
})

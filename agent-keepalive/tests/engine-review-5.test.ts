import { expect, test } from 'claude-code/testing'
import { SECOND, SESSION, T0, at, coreState, logLines, report, row, session } from './engine-harness'

test('R5 report end precedes a later result imported during its held-state read', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  await at(w, 272*SECOND)
  let intercepted = false
  w.onStateGet = async e => {
    if (e.key !== 'held' || intercepted) return
    intercepted = true
    await w.clock.sleep(2*SECOND)
    const key = 'agent-keepalive/held/'
    const old = w.state.get(key) ?? {value:{session:SESSION,agents:{}},version:0}
    const value = JSON.parse(JSON.stringify(old.value))
    value.agents['ping-1'] = [
      {kind:'step',index:0,at:T0+271*SECOND},
      {kind:'result',at:T0+273*SECOND,usage:{model:'test',input_tokens:0,output_tokens:1,cache_read_input_tokens:10000,cache_creation_input_tokens:0},serverToolUses:0},
    ]
    value.passed = ['ping-1']
    w.state.set(key,{value,version:old.version+1})
  }
  const pending = report($, w, 'ping-1')
  await at(w, 274*SECOND)
  await pending
  w.onStateGet = undefined
  expect(intercepted).toBe(true)
  await at(w, 276*SECOND)
  expect({outcomes:logLines(w).filter(l => l.event === 'ping').map(l => [l.outcome,l.reason ?? null]), warm:(coreState(w) as any).helpers['helper-a'].warm}).toEqual({outcomes:[['failed','ended-early']],warm:false})
})

test('R5 report ends immediately with an earlier result imported during its held-state read', async ($, on) => {
  const w = await session($, on, { agents: [row('helper-a')] })
  await at(w, 272*SECOND)
  let intercepted = false
  w.onStateGet = async e => {
    if (e.key !== 'held' || intercepted) return
    intercepted = true
    await w.clock.sleep(2*SECOND)
    const key = 'agent-keepalive/held/'
    const old = w.state.get(key) ?? {value:{session:SESSION,agents:{}},version:0}
    const value = JSON.parse(JSON.stringify(old.value))
    value.agents['ping-1'] = [
      {kind:'step',index:0,at:T0+271*SECOND},
      {kind:'result',at:T0+271*SECOND,usage:{model:'test',input_tokens:0,output_tokens:1,cache_read_input_tokens:10000,cache_creation_input_tokens:0},serverToolUses:0},
    ]
    value.passed = ['ping-1']
    w.state.set(key,{value,version:old.version+1})
  }
  const pending = report($, w, 'ping-1')
  await at(w, 274*SECOND)
  await pending
  w.onStateGet = undefined
  expect(intercepted).toBe(true)
  expect(Object.keys((coreState(w) as any).pings)).toEqual([])
  expect({outcomes:logLines(w).filter(l => l.event === 'ping').map(l => [l.outcome,l.reason ?? null]), warm:(coreState(w) as any).helpers['helper-a'].warm}).toEqual({outcomes:[['reused',null]],warm:true})
})

for (const resultFirst of [false, true]) {
  test(`R5 held list outside tick: result first ${resultFirst}`, async ($, on) => {
    const w = await session($, on, { agents: [row('helper-a')] })
    await at(w, 274*SECOND)
    const key = 'agent-keepalive/held/'
    const old = w.state.get(key) ?? { value: { session: SESSION, agents: {} }, version: 0 }
    const value = JSON.parse(JSON.stringify(old.value))
    const result = { kind:'result', at:T0+(resultFirst ? 272 : 273)*SECOND, usage:{model:'test',input_tokens:0,output_tokens:1,cache_read_input_tokens:10000,cache_creation_input_tokens:0},serverToolUses:0 }
    const end = { kind:'end',status:'completed',at:T0+(resultFirst ? 273 : 272)*SECOND }
    value.agents['ping-1'] = [{kind:'step',index:0,at:T0+271*SECOND}, ...(resultFirst ? [result,end] : [end,result])]
    w.state.set(key, {value, version:old.version+1})
    await report($, w, 'ping-1')
    expect(logLines(w).filter(l => l.event === 'ping').map(l => l.outcome)).toEqual(resultFirst ? ['reused'] : [])
    if (resultFirst) expect(Object.keys((coreState(w) as any).pings)).toEqual([])
    await at(w, 276*SECOND)
    expect(logLines(w).filter(l => l.event === 'ping').map(l => [l.outcome,l.reason ?? null])).toEqual(resultFirst ? [['reused',null]] : [['failed','ended-early']])
  })
}

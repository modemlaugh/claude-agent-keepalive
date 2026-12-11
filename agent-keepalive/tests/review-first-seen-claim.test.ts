import { expect } from 'claude-code/testing'
import { acrossReload, session, row, at, coreState, step, report, spawnsOf } from './engine-harness'
import type { CoreState } from '../types'
const KEY='agent-keepalive/core/'
const ZERO={model:'claude-opus-5-5',cache_read_input_tokens:0,cache_creation_input_tokens:100000,input_tokens:0,output_tokens:1}
acrossReload('review: a new copy claims before the first-sighting save', {timeoutMs:20000}, async ($,on,kept)=>{
  const w=await session($,on,{kept,agents:[row('h1',{at:null,type:'reviewer'}),row('h2',{at:null,type:'reviewer'})]})
  w.project='/A'
  let claimed=false
  w.onStateSet=e=>{
    if(claimed||e.key!=='core')return
    const standing=w.state.get(KEY)!
    // A new copy's claimState reads the previously saved state and wins its
    // conditional write before the old tick's write checks that version.
    w.state.set(KEY,{value:JSON.parse(JSON.stringify(standing.value)),version:standing.version+1})
    claimed=true
  }
  await at(w,5000)
  expect(claimed).toBe(true)
  expect(w.stateRefusals.some(e=>e.key==='core')).toBe(true)
  w.onStateSet=undefined
  return w
},async($,on,kept)=>{
  const w=await session($,on,{kept})
  w.project='/B'
  w.agents=[row('h1',{type:'reviewer'}),row('h2',{type:'reviewer'})]
  await at(w,270000)
  for(const id of ['h1','h2']){
    const ping=spawnsOf(w,id)[0]!.agentId!
    w.usage.set(ping,ZERO)
    await step($,ping,0)
    await report($,w,ping)
  }
  w.agents.push(row('h3',{type:'reviewer'}))
  await at(w,275000)
  const facts=(coreState(w) as CoreState).calibration.unshared
  expect(facts?.find(e=>e.project==='/B'&&e.type==='reviewer')).toBeUndefined()
  expect(spawnsOf(w,'h3')).toHaveLength(1)
})

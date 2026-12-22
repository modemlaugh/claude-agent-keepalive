import { expect } from 'claude-code/testing'
import { ZERO_READ, acrossReload, answer, callsOf, emptyReply, session, row, at, coreState } from './engine-harness'
import type { CoreState } from '../types'
const KEY='agent-keepalive/core/'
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
  for(const id of ['h1','h2'])answer(w,id,emptyReply(ZERO_READ))
  await at(w,270000)
  expect(['h1','h2'].map(id=>callsOf(w,id).length)).toEqual([1,1])
  w.agents.push(row('h3',{type:'reviewer'}))
  answer(w,'h3','held')
  await at(w,275000)
  const facts=(coreState(w) as CoreState).calibration.unshared
  expect(facts?.find(e=>e.project==='/B'&&e.type==='reviewer')).toBeUndefined()
  expect(callsOf(w,'h3')).toHaveLength(1)
})

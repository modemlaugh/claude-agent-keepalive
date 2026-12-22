import { expect, test } from 'claude-code/testing'
import { SECOND, T0, ZERO_READ, acrossReload, answer, at, callsOf, claimByNewCopy, coreState, emptyReply, logLines, release, row, session } from './engine-harness'
import type { Kept } from './engine-harness'
import type { CoreState } from '../types'
import { calibration } from './core-fixtures'
// probes of the third open search of #28 (candidate 6a88620). each test states
// what the design or the issue's ruling says; a pass means the candidate holds it.
//
// U28-s1: one zero-read ping counted twice across a hot reload, while a replaced
// copy still wrote its calibration to the store. a replaced copy writes none.

test('U28-s1a: an old copy replaced at the commit of a zero-read result leaves the store unchanged and logs nothing', async ($, on) => {
  const w = await session($, on, { helpersAfterFirstTick: true, agents: [row('helper-a')] })
  answer(w, 'helper-a', 'held')
  await at(w, 277 * SECOND)
  const before = JSON.stringify(w.store.get('calibration-from'))
  const sets = w.storeSets.length
  // the new copy claims the state just before the old copy's write of the result.
  let claimed: unknown
  w.onStateSet = () => {
    w.onStateSet = undefined
    claimed = claimByNewCopy(w)
  }
  await release(w, 'helper-a', emptyReply(ZERO_READ))
  expect(claimed).toBeDefined()
  // the state the new copy took: the ping is in flight, with no result.
  expect(Object.keys((coreState(w) as CoreState).pings)).toEqual(['helper-a@1270000'])
  expect(w.stateRefusals).toHaveLength(1)
  expect(JSON.stringify(w.store.get('calibration-from'))).toBe(before)
  expect(w.storeSets).toHaveLength(sets)
  expect(sets).toBeGreaterThan(0)
  expect(logLines(w).filter(one => one.event === 'ping')).toEqual([])
})

// a probe of the third open search of #28 (candidate 6a88620): the wiring's
// tick line, "A failed read changes nothing." a pass means the candidate holds it.

// the plugin's store, whose reads fail while `isFailing` is set
class FailingStore extends Map<string, unknown> {
  isFailing = false
  override get(key: string): unknown {
    if (this.isFailing) throw new Error('the store cannot be read in this test')
    return super.get(key)
  }
}

test('probe: a failed read of the store at a tick leaves the session\'s marks as they were', async ($, on) => {
  const marked = [{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: 1_000_000, zero: true }, { id: 'seed1', at: 1_000_000, zero: true }] }]
  const store = new FailingStore()
  const kept: Kept = { state: new Map(), files: new Map(), store, agents: [], now: null }
  const w = await session($, on, { agents: [row('a', { type: 'x' })], kept, store: { 'calibration-from': { pingAfterMs: 270000, delays: [], lateness: [], unshared: marked } } })
  await at(w, 10_000)
  const before = (w.state.get('agent-keepalive/core/')?.value as CoreState).calibration.unshared
  expect(before).toEqual(marked)
  // from here every read of the store fails
  store.isFailing = true
  await at(w, 275_000)
  const own = (w.state.get('agent-keepalive/core/')?.value as CoreState).calibration.unshared
  expect(own, JSON.stringify(own)).toEqual(marked)
  // the mark still holds a: no ping
  expect(callsOf(w, 'a')).toEqual([])
})

test('U28-r2-1 actual hooks retain a false mark after delayed reuse',async($,on)=>{
 const w=await session($,on,{helpersAfterFirstTick:true,agents:['a','b','c'].map(id=>row(id))})
 for(const id of ['a','b','c'])answer(w,id,'held')
 await at(w,271000)
 await release(w,'a',emptyReply(ZERO_READ))
 await at(w,273000)
 await release(w,'c',emptyReply(ZERO_READ))
 await at(w,274000)
 await release(w,'b')
 expect((coreState(w) as CoreState).calibration.unshared![0]!.seen.at(-1)!.zero).toBe(false)
 await at(w,275000)
 w.agents.push(row('d',{at:T0+5000}))
 await at(w,280000)
 expect(callsOf(w,'d')).toHaveLength(1)
})
acrossReload('U28-r2-3 resumed nonempty observations adopt a newer stored mark',{},
 async($,on,kept)=>{
  const cal={pingAfterMs:270000,delays:[],lateness:[],unshared:[{ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: false }] }]}
  const w=await session($,on,{kept,storedCalibration:cal})
  w.store.set('calibration-from',{...cal,unshared:[{ project: '/projects/demo', type: 'x', seen: [{ id: 'new0', at: T0+1, zero: true }, { id: 'seed1', at: T0+1, zero: true }] }]})
  return w
 },async($,on,kept)=>{
  const w=await session($,on,{kept})
  expect((coreState(w) as any).calibration.unshared).toEqual([{ project: '/projects/demo', type: 'x', seen: [{ id: 'new0', at: T0+1, zero: true }, { id: 'seed1', at: T0+1, zero: true }] }])
 })

test('U28-r2-2 a concurrent stale store write is repaired on subsequent ticks', async ($,on)=>{
  const own={ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }, { id: 'seed1', at: T0, zero: true }] }
  const stable=(unshared:any[])=>calibration({lateness:Array(20).fill(0),unshared})
  const w=await session($,on,{agents:[],storedCalibration:stable([own])})
  await at(w,5000)
  // A second session's read-modify-write began before this mark was saved,
  // and its delayed set lands now with only its own type.
  w.store.set('calibration-from',stable([{ project: '/projects/demo', type: 'y', seen: [{ id: 'seed0', at: T0+1, zero: false }] }]))
  await at(w,10000) // union changes locally and is written
  // Another outstanding write, made from the same earlier snapshot, lands.
  w.store.set('calibration-from',stable([{ project: '/projects/demo', type: 'y', seen: [{ id: 'seed0', at: T0+1, zero: false }] }]))
  await at(w,15000)
  await at(w,20000)
  expect((coreState(w) as any).calibration.unshared.some((e:any)=>e.type==='x')).toBe(true)
  expect((w.store.get('calibration-from') as any).unshared).toHaveLength(2)
})



test('same entries in opposite session orders converge without repeated writes', async ($,on) => {
 const x={ project: '/projects/demo', type: 'x', seen: [{ id: 'seed0', at: T0, zero: true }] },y={ project: '/projects/demo', type: 'y', seen: [{ id: 'seed0', at: T0, zero: false }] }
 const cal=calibration({lateness:Array(20).fill(0),unshared:[x,y]})
 const w=await session($,on,{storedCalibration:cal})
 await at(w,5000)
 w.store.set('calibration-from',{...cal,unshared:[y,x]})
 await at(w,10000)
 expect((w.store.get('calibration-from') as typeof cal).unshared).toEqual([x,y])
 const count=w.storeSets.length
 await at(w,15000);await at(w,20000)
 expect(w.storeSets.length).toBe(count)
})

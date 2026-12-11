import { expect, test } from 'claude-code/testing'
import type { On, TurnUsage } from 'claude-code'
import { SECOND, SESSION, T0, acrossReload, at, coreState, logOf, pingOf, report, row, session, spawnsOf, stateOf, step } from './engine-harness'
import type { Kept, World } from './engine-harness'
import type { Engine } from 'claude-code/testing'
import type { CoreState, LogRecord } from '../types'
import { calibration } from './core-fixtures'
// probes of the third open search of #28 (candidate 6a88620). each test states
// what the design or the issue's ruling says; a pass means the candidate holds it.
//
// U28-s1: one zero-read ping counted twice across a hot reload. the old copy
// takes the ping's result into its core, finds at the commit that the new copy
// took the session's state, writes its calibration to the store all the same
// (saveNow -> writeCalibration) and hands the result over. the new copy's tick
// imports the stored count (runTick's merge), and a later tick delivers the
// handed result, which counts again: two counts from one ping, and the default
// type is marked. ruling: "a type is marked only after maxUnsharedPings (2) such
// pings in a row".

const ZERO_READ: TurnUsage = { model: 'claude-opus-5-5', cache_read_input_tokens: 0, cache_creation_input_tokens: 100_000, input_tokens: 0, output_tokens: 1 }
const CORE_AT = 'agent-keepalive/core/'
const HELD_AT = 'agent-keepalive/held/'
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

type OldCopy = {
  ping: string
  // the unchanged calibration and the result handed over after replacement
  store: unknown
  handed: unknown
  // what stood before those two writes
  storeBefore: unknown
  heldBefore: { value: unknown; version: number } | undefined
  claimed: CoreState | null
}

// the old copy's session up to the reload: helper-a (general-purpose) is pinged at 275 s; its
// ping's first step starts at 277 s and reads nothing. the new copy claims the session's state
// between the old copy's commit of the step's start and its commit of the step's result.
async function oldCopy($: Engine, on: On, kept?: Kept): Promise<{ w: World; old: OldCopy }> {
  const w = await session($, on, { agents: [row('helper-a')], kept })
  await at(w, 275 * SECOND)
  const ping = pingOf(w, 'helper-a')
  w.usage.set(ping, ZERO_READ)
  await w.clock.advance(2 * SECOND)
  const old: OldCopy = { ping, store: undefined, handed: undefined, storeBefore: copy(w.store.get('calibration')), heldBefore: undefined, claimed: null }
  let coreWrites = 0
  let isClaimed = false
  w.onStateSet = e => {
    if (e.key === 'core') {
      coreWrites++
      if (coreWrites !== 2) return
      // the new copy claims the state: the step's start is in it, its result is not
      const standing = w.state.get(CORE_AT)!
      old.claimed = copy(standing.value as CoreState)
      w.state.set(CORE_AT, { value: copy(standing.value), version: standing.version + 1 })
      isClaimed = true
      return
    }
    if (e.key === 'held' && isClaimed && old.heldBefore === undefined) old.heldBefore = copy(w.state.get(HELD_AT))
  }
  await step($, ping, 0)
  w.onStateSet = undefined
  old.store = copy(w.store.get('calibration'))
  const held = stateOf(w, 'held')?.value as { agents: Record<string, unknown[]> }
  old.handed = copy(held.agents[ping]?.at(-1))
  return { w, old }
}

test('U28-s1a: an old copy replaced at the commit of a zero-read result leaves the store unchanged and hands the result over', async ($, on) => {
  const { w, old } = await oldCopy($, on)
  expect(old.claimed).not.toBeNull()
  const claimedPing = Object.values(old.claimed!.pings)[0]
  // the state the new copy took: the first step started, no result
  expect(claimedPing?.requestAt).toBe(T0 + 277 * SECOND)
  expect(claimedPing?.measured).toBe(false)
  // the replaced copy publishes only the handover
  expect(old.store).toEqual(old.storeBefore)
  // and handed the same result over to the copy that holds the state
  expect((old.handed as { kind: string }).kind).toBe('result')
  expect(w.storeSets.length).toBeGreaterThan(0)
})

// the reload: the new copy resumes the state the old one left, with the ping's first step
// started. the old copy's two writes (the store's calibration, then the handed result, in that
// order, as saveNow and then handOver make them) land in `landing`.
let carried: OldCopy | null = null
for (const landing of ['inside a tick', 'none of the count', 'before a tick'] as const) {
  acrossReload(
    `U28-s1b: one zero-read ping, old copy's writes landing ${landing}: general-purpose stays eligible`,
    { timeoutMs: 20_000 },
    async ($, on, kept) => {
      const { w, old } = await oldCopy($, on, kept)
      // the old copy's two writes have not landed yet: they come after the new copy's start
      if (old.storeBefore === undefined) kept.store.delete('calibration')
      else kept.store.set('calibration', copy(old.storeBefore))
      if (old.heldBefore === undefined) throw new Error('the old copy handed nothing over')
      kept.state.set(HELD_AT, copy(old.heldBefore))
      carried = old
      return w
    },
    async ($, on, kept) => {
      const old = carried!
      carried = null
      const w = await session($, on, { kept })
      const land = () => {
        if (landing !== 'none of the count') w.store.set('calibration', copy(old.store))
        const standing = w.state.get(HELD_AT)
        const value = copy((standing?.value ?? { session: SESSION, agents: {} }) as { agents: Record<string, unknown[]> })
        value.agents[old.ping] = [...(value.agents[old.ping] ?? []), copy(old.handed)]
        w.state.set(HELD_AT, { value, version: (standing?.version ?? 0) + 1 })
      }
      if (landing === 'before a tick') land()
      else {
        // inside the tick: after its read of the held events, before its read of the store
        let isLanded = false
        w.onList = () => {
          if (isLanded) return
          isLanded = true
          land()
        }
      }
      await w.clock.advance(5 * SECOND)
      const afterFirst = JSON.stringify((w.state.get(CORE_AT)?.value as CoreState).calibration.unshared)
      await w.clock.advance(5 * SECOND)
      w.onList = undefined
      const afterSecond = JSON.stringify((w.state.get(CORE_AT)?.value as CoreState).calibration.unshared)
      // helper-d, another general-purpose helper, makes a request and waits
      const dAt = w.clock.now()
      w.agents.push(row('helper-d', { at: dAt }))
      await w.clock.set(dAt + 280 * SECOND)
      const log = logOf(w, SESSION)
      const marks = log.filter((one: LogRecord) => one.event === 'calibrate' && one.reason === 'unshared')
      const stops = log.filter((one: LogRecord) => one.event === 'stop' && one.reason === 'unshared')
      const detail = `after the first tick: ${afterFirst}; after the second: ${afterSecond}; marks: ${JSON.stringify(marks)}; stops: ${JSON.stringify(stops)}`
      // one zero-read ping is not two in a row: helper-d gets its ping
      expect(spawnsOf(w, 'helper-d').length, detail).toBe(1)
    },
  )
}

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
  const marked = [{ type: 'x', misses: 2, at: 1_000_000, markedAt: 1_000_000 }]
  const store = new FailingStore()
  const kept: Kept = { state: new Map(), files: new Map(), store, agents: [], now: null, minted: 0 }
  const w = await session($, on, { agents: [row('a', { type: 'x' })], kept, store: { calibration: { pingAfterMs: 270000, delays: [], lateness: [], unshared: marked } } })
  await at(w, 10_000)
  const before = (w.state.get('agent-keepalive/core/')?.value as CoreState).calibration.unshared
  expect(before).toEqual(marked)
  // from here every read of the store fails
  store.isFailing = true
  await at(w, 275_000)
  const own = (w.state.get('agent-keepalive/core/')?.value as CoreState).calibration.unshared
  expect(own, JSON.stringify(own)).toEqual(marked)
  // the mark still holds a: no ping
  expect(spawnsOf(w, 'a')).toEqual([])
})

const zero={model:'claude-opus-5-5',cache_read_input_tokens:0,cache_creation_input_tokens:100000,input_tokens:0,output_tokens:1}
test('U28-r2-1 actual hooks retain a false mark after delayed reuse',async($,on)=>{
 const w=await session($,on,{agents:['a','b','c'].map(id=>row(id))})
 await at(w,271000)
 const a=pingOf(w,'a'),b=pingOf(w,'b'),c=pingOf(w,'c')
 w.usage.set(a,zero);w.usage.set(c,zero)
 await step($,a,0); await report($,w,a)
 await at(w,272000)
 let release!:()=>void
 w.gates.set(b,new Promise<void>(r=>{release=r}))
 const pending=step($,b,0)
 for(let i=0;i<1000&&!w.steps.some(s=>s.agentId===b);i++) await Promise.resolve()
 expect(w.steps.some(s=>s.agentId===b)).toBe(true)
 await at(w,273000)
 await step($,c,0);await report($,w,c)
 await at(w,274000)
 release();await pending;await report($,w,b)
 expect((coreState(w) as any).calibration.unshared[0].misses).toBe(0)
 await at(w,275000)
 w.agents.push(row('d',{at:T0+5000}))
 await at(w,280000)
 expect(spawnsOf(w,'d')).toHaveLength(1)
})
acrossReload('U28-r2-3 resumed nonempty observations adopt a newer stored mark',{},
 async($,on,kept)=>{
  const cal={pingAfterMs:270000,delays:[],lateness:[],unshared:[{type:'x',misses:0,at:T0}]}
  const w=await session($,on,{kept,storedCalibration:cal})
  w.store.set('calibration',{...cal,unshared:[{type:'x',misses:2,at:T0+1,markedAt:T0+1}]})
  return w
 },async($,on,kept)=>{
  const w=await session($,on,{kept})
  expect((coreState(w) as any).calibration.unshared).toEqual([{type:'x',misses:2,at:T0+1,markedAt:T0+1}])
 })

test('U28-r2-2 a concurrent stale store write is repaired on subsequent ticks', async ($,on)=>{
  const own={type:'x',misses:2,at:T0,markedAt:T0}
  const stable=(unshared:any[])=>calibration({lateness:Array(20).fill(0),unshared})
  const w=await session($,on,{agents:[],storedCalibration:stable([own])})
  await at(w,5000)
  // A second session's read-modify-write began before this mark was saved,
  // and its delayed set lands now with only its own type.
  w.store.set('calibration',stable([{type:'y',misses:0,at:T0+1}]))
  await at(w,10000) // union changes locally and is written
  // Another outstanding write, made from the same earlier snapshot, lands.
  w.store.set('calibration',stable([{type:'y',misses:0,at:T0+1}]))
  await at(w,15000)
  await at(w,20000)
  expect((coreState(w) as any).calibration.unshared.some((e:any)=>e.type==='x')).toBe(true)
  expect((w.store.get('calibration') as any).unshared).toHaveLength(2)
})

test('stored reset precedes a step result and stable merges stop writing', async ($,on) => {
 const cal=calibration({lateness:Array(20).fill(0),unshared:[{type:'general-purpose',misses:1,at:T0}]})
 const w=await session($,on,{agents:[row('a')],storedCalibration:cal})
 await at(w,275000)
 const p=pingOf(w,'a');w.usage.set(p,ZERO_READ)
 w.store.set('calibration',{...cal,unshared:[{type:'general-purpose',misses:0,at:T0+275000}]})
 await step($,p,0)
 expect((coreState(w) as CoreState).calibration.unshared?.[0]?.misses).toBe(1)
 await at(w,280000)
 const count=w.storeSets.length
 await at(w,285000)
 expect(w.storeSets.length).toBe(count)
})

test('same entries in opposite session orders converge without repeated writes', async ($,on) => {
 const x={type:'x',misses:1,at:T0},y={type:'y',misses:0,at:T0}
 const cal=calibration({lateness:Array(20).fill(0),unshared:[x,y]})
 const w=await session($,on,{storedCalibration:cal})
 await at(w,5000)
 w.store.set('calibration',{...cal,unshared:[y,x]})
 await at(w,10000)
 expect((w.store.get('calibration') as typeof cal).unshared).toEqual([x,y])
 const count=w.storeSets.length
 await at(w,15000);await at(w,20000)
 expect(w.storeSets.length).toBe(count)
})

acrossReload('stored reset precedes a handed result at the tick', {},
 async ($,on,kept) => {
  const {w,old}=await oldCopy($,on,kept)
  const standing=kept.state.get(CORE_AT)!
  const value=copy(standing.value as CoreState)
  value.calibration.unshared=[{type:'general-purpose',misses:1,at:T0}]
  kept.state.set(CORE_AT,{value,version:standing.version})
  if (old.heldBefore === undefined) throw new Error('missing handover')
  kept.state.set(HELD_AT,copy(old.heldBefore))
  carried=old
  return w
 }, async ($,on,kept) => {
  const old=carried!;carried=null
  const w=await session($,on,{kept})
  const cal=(coreState(w) as CoreState).calibration
  w.store.set('calibration',{...cal,unshared:[{type:'general-purpose',misses:0,at:T0+276999}]})
  const standing=w.state.get(HELD_AT)!
  const value=copy(standing.value as {session:string;agents:Record<string,unknown[]>})
  value.agents[old.ping]=[copy(old.handed)]
  w.state.set(HELD_AT,{value,version:standing.version+1})
  await w.clock.advance(5*SECOND)
  expect((coreState(w) as CoreState).calibration.unshared?.[0]?.misses).toBe(1)
 })

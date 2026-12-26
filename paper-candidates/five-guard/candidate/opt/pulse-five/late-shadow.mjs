// Diagnostic for Five paper takers. This file never opens a ledger, schedules
// an action or sends a signal. Only inspect the paired feed of this order.
// Error bands are scenarios, not measurements of the venue's clock.
import {isDeepStrictEqual} from 'node:util'
import {execute,DEPTH_SHARE,executionVersion} from '../zerbit-competition/depth.mjs'
import {onGrid} from '../zerbit-competition/execution-clock.mjs'
import {probe,maxAge} from './base/paired-core.mjs'
import {delay,takers} from './rules.mjs'

const errors=[0,1,2,6],radius=errors.at(-1)
const envelope={version:1,shadowOnly:true}
const positive=n=>Number.isFinite(n)&&n>0
const integer=n=>Number.isSafeInteger(n)&&n>=0
const disputed=(ms,reason)=>({ms,reason,verdict:'unknown',strict:'unknown'})
const unavailable=reason=>({...envelope,reason,cases:errors.map(ms=>disputed(ms,reason))})
const requireState=(ok,code)=>{if(!ok)throw new Error(code)}
const number=x=>typeof x==='number'||(typeof x==='string'&&x.trim())?Number(x):NaN
const key=p=>Math.round(p*1e8)

// Compare both directions. Even a bad level outside the limit is evidence
// against the reliability of this source. Do not repair a partial book.
function checkDepth(b,step){
 for(const i of [0,1]){
  const side=b.books[i],other=b.books[1-i]
  requireState(side.BUY.size&&side.SELL.size&&side.bid<side.ask,'empty_or_crossed')
  requireState(side.BUY.size===other.SELL.size&&side.BUY.size<=2048,'book_size')
  const prices=new Map()
  let bid=0,ask=1
  for(const [p,n] of side.BUY){
   requireState(positive(n)&&onGrid(p,step),'dirty_level')
   prices.set(key(1-p),n)
   bid=Math.max(bid,p)
  }
  for(const [p,n] of other.SELL){
   requireState(positive(n)&&onGrid(p,step)&&prices.get(key(p))===n,'dirty_pair')
   ask=Math.min(ask,p)
  }
  requireState(prices.size===side.BUY.size&&bid===side.bid&&ask===other.ask,'dirty_top')
 }
}

function priorDebits(history,model,start,side){
 requireState(Array.isArray(history),'missing_history')
 const prev=history.findLast(r=>r.model===model&&(r.market??r.start)===start&&r.side===side&&r.ownDepth!=null)
 if(!prev)return []
 const depth=prev.ownDepth
 requireState(depth&&typeof depth==='object'&&!Array.isArray(depth),'invalid_history')
 const keys=Object.keys(depth)
 requireState(keys.length<=128,'history_limit')
 const ownDepth={}
 for(const p of keys){
  const pair=depth[p]
  requireState(+p>0&&+p<1&&String(+p)===p&&Array.isArray(pair)&&pair.length===2&&
   positive(pair[0])&&Number.isFinite(pair[1])&&pair[1]>=0,'invalid_debit')
  ownDepth[p]=[...pair]
 }
 return [{model,start,side,ownDepth}]
}

function compare(slices,mark,target,ms){
 if(mark.t<=target+ms)return disputed(ms,'watermark_too_early')
 // An exchange timestamp inside the band can be either side of the order.
 // At equal times include every sequence cut, including transient states.
 const range=slices.filter(s=>s.until>=target-ms)
 if(!range.length)return disputed(ms,'no_slice')
 if(range.some(s=>s.pairTimes.some(([t])=>target+ms-t>maxAge)))return disputed(ms,'stale_slice')
 const first=range[0]
 const same=range.every(s=>isDeepStrictEqual(s.outcome,first.outcome)&&
  isDeepStrictEqual(s.debits,first.debits))
 if(!same)return disputed(ms,'ambiguous_cut')
 const verdict=first.outcome.fill?'open':'miss'
 const full=range.every(s=>isDeepStrictEqual(s.ownDepth,first.ownDepth))
 return {ms,verdict,strict:full?verdict:'unknown',firstSeq:first.seq,lastSeq:range.at(-1).seq,
  ...(!full&&{reason:'different_raw_size'})}
}

function track(book,intent,model,history,target){
 const {at,start,condition,rate,min,side,placedStep:step,placedEpoch:epoch,placedSeq}=intent
 const tokens=[...intent.tokens],order={...intent.order}
 const {tickVersion,gridRx,tickAt}=book.meta
 const broken=book.broken
 requireState(takers.includes(model)&&integer(start)&&integer(at)&&target===at+delay&&
  Math.floor(at/300000)*300===start&&target+radius<(start+300)*1000,'initial_clock')
 requireState(typeof condition==='string'&&condition&&tokens.length===2&&tokens[0]!==tokens[1]&&
  tokens.every(t=>typeof t==='string'&&t)&&typeof epoch==='string'&&epoch&&integer(placedSeq),'initial_market')
 requireState((side===0||side===1)&&positive(order.dollars)&&order.shares==null&&
  onGrid(order.maxPrice,step)&&positive(min)&&Number.isFinite(rate)&&rate>=0,'initial_order')
 requireState(book.ready(at)&&!(tickAt>at||gridRx>at),'initial_book')
 const prior=priorDebits(history,model,start,side)
 let seq=placedSeq,lastRx=at,mark,hasLate=false,levelCount=0
 const states=[]
 const times=book.books.map(q=>[q.t,q.rx])
 requireState(times.every(([t,rx])=>integer(t)&&t>0&&integer(rx)&&t<=rx&&rx<=at&&at-t<=maxAge),'initial_times')
 function current(b){
  const m=b.meta
  requireState(b===book&&!b.failed&&!b.blocked&&b.broken===broken&&m.start===start&&
   m.condition===condition&&m.rate===rate&&m.min===min&&tokens.every((t,i)=>m.tokens[i]===t),'book_changed')
  requireState(m.tickSize===step&&m.tickVersion===tickVersion&&m.gridRx===gridRx&&m.tickAt===tickAt,'grid_changed')
  for(const i of [0,1]){
   const c=b.cursors[i],q=b.books[i]
   requireState(c?.epoch===epoch&&c.seq===seq&&q.t===times[i][0]&&q.rx===times[i][1],'unverified_cursor')
  }
 }
 current(book)
 checkDepth(book,step)
 function observe(b,x,rx){
  current(b)
  requireState(!mark&&x.market===condition&&x.event_type==='price_change','unverified_event')
  const t=number(x.timestamp)
  requireState(integer(t)&&integer(rx)&&t<=rx&&rx>=lastRx&&times.every(([prev])=>t>=prev)&&
   rx<=target+5000&&rx<(start+300)*1000,'event_clock')
  const changes=x.price_changes
  requireState(Array.isArray(changes)&&changes.length===2,'unpaired_message')
  // Only an atomic mirrored pair with the next sequence is supported.
  // Multi-update or split-token messages are deliberately inconclusive.
  for(const r of changes){
   requireState(tokens.includes(r.asset_id)&&r.epoch===epoch&&integer(r.seq)&&r.seq===seq+1,'gap_or_epoch')
   requireState(['BUY','SELL'].includes(r.side)&&onGrid(number(r.price),step)&&
    Number.isFinite(number(r.size))&&number(r.size)>=0,'invalid_update')
  }
  const [a,d]=changes
  requireState(a.asset_id!==d.asset_id&&a.side!==d.side&&key(1-number(a.price))===key(number(d.price))&&
   number(a.size)===number(d.size),'disputed_pair')
  // Freeze BEFORE the next update, all the way through the first t>target.
  // Bound memory and work on busy feeds. No sweep is run on the normal path.
  if(t>=target-radius&&(t<=target||hasLate)){
   requireState(states.length<32&&(levelCount+=b.books[side].SELL.size)<=4096,'slice_limit')
   checkDepth(b,step)
   states.push({seq,until:t,pairTimes:times.map(z=>[...z]),raw:[...b.books[side].SELL]})
  }
  lastRx=rx
  seq++
  times[0]=[t,rx];times[1]=[t,rx]
  if(t>target)mark={epoch,seq,t,rx}
  else if(rx>target)hasLate=true
 }
 function report(b,rx){
  current(b)
  requireState(mark&&mark.rx===rx&&hasLate,'missing_late_or_watermark')
  checkDepth(b,step)
  const slices=states.map(({raw,...state})=>{
   const row={model,start,side}
   const levels=raw.slice().sort((a,b)=>a[0]-b[0])
   const outcome=execute(row,prior,levels,d=>probe(d,order,rate,min))
   requireState(outcome.fill||['cap_or_depth','depth_consumed'].includes(outcome.reason),'unsupported_outcome')
   const ownDepth=row.ownDepth
   const debits=Object.fromEntries(Object.entries(ownDepth).map(([k,v])=>[k,v[1]]))
   // The exact pre-discount asks allow replay including the minimum-size
   // and limit checks. No prices from the confirming event appear here.
   return {...state,raw:levels,outcome,ownDepth,debits}
  })
  const cases=errors.map(ms=>compare(slices,mark,target,ms))
  const value={...envelope,executionVersion,share:DEPTH_SHARE,target,epoch,placedSeq,step,
   prior:prior[0]?.ownDepth??{},watermark:mark,slices,cases}
  requireState(Buffer.byteLength(JSON.stringify(value))<=16384,'evidence_limit')
  return value
 }
 return {observe,report}
}

// This diagnostic never changes the financial result, even if it fails.
export function createLateShadow(book,intent,model,history,target){
 let tracker,fault
 function disable(e){
  fault=e instanceof Error&&/^[a-z_]+$/.test(e.message)?e.message:'invalid_evidence'
  tracker=null
 }
 try{tracker=track(book,intent,model,history,target)}catch(e){disable(e)}
 return {
  observe(b,x,rx){try{tracker?.observe(b,x,rx)}catch(e){disable(e)}},
  report(b,rx){
   try{if(tracker)return tracker.report(b,rx)}catch(e){disable(e)}
   return unavailable(fault)
  }
 }
}

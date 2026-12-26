import {isDeepStrictEqual} from 'node:util'
import {execute,executionVersion,DEPTH_SHARE} from '../zerbit-competition/depth.mjs'
import {checkedPair,onGrid} from '../zerbit-competition/execution-clock.mjs'
import {probe,maxAge} from './base/paired-core.mjs'

export const depthReason=r=>r==='cap_or_depth'||r==='depth_consumed'
const pair=a=>Array.isArray(a)&&a.length===2&&0 in a&&1 in a
const priceKey=p=>Math.round(p*1e8)
function verifiedBook(books,step,side){
 if(!pair(books))return false
 const best=[]
 for(const book of books){
  if(!pair(book))return false
  const top=[]
  for(const rows of book){
   if(!Array.isArray(rows)||!rows.length)return false
   const keys=new Set()
   let p=top.length?1:0
   for(const row of rows){
    if(!pair(row)||!onGrid(row[0],step)||!Number.isFinite(row[1])||row[1]<=0)return false
    const k=priceKey(row[0])
    if(keys.has(k))return false
    keys.add(k)
    p=top.length?Math.min(p,row[0]):Math.max(p,row[0])
   }
   top.push(p)
  }
  if(top[0]>=top[1])return false
  best.push(top)
 }
 if(!best.every(([bid],i)=>Math.abs(bid+best[1-i][1]-1)<1e-7))return false
 // A contradictory size at the same complementary price cannot certify
 // exhaustion. Do not combine quantities or create liquidity from a bid.
 const opposite=new Map(books[1-side][0].map(([p,n])=>[priceKey(1-p),n]))
 return books[side][1].every(([p,n])=>!opposite.has(priceKey(p))||opposite.get(priceKey(p))===n)
}

// Replay the rejection against the stored order and SQLite debit history.
// Never infer a new outcome for a legacy row or trust a supplied debit.
export function checkedDepthRejection(o,v,m,history){
 const x=v.depthProof,w=x?.watermark
 if(!x||!w||!depthReason(v.reason)||v.fill||v.resting||v.levels!=null||v.offTickProof||
    v.executionVersion!==executionVersion||x.share!==DEPTH_SHARE)return false
 if(x.market!==o.condition||x.side!==o.side||x.placedAt!==o.at||x.target!==o.release||
    x.limit!==o.order.maxPrice||x.min!==o.min||!(Number.isFinite(o.min)&&o.min>0)||
    x.placedStep!==o.placedStep||!onGrid(x.limit,o.placedStep)||
    v.step!==x.step||!onGrid(x.limit,x.step))return false
 if(!pair(x.pairTimes)||!checkedPair(o,v,m,x)||!isDeepStrictEqual(v.pairTimes,x.pairTimes)||
    x.epoch!==o.placedEpoch||x.epoch!==v.epoch||v.seq!==x.seq||
    !Number.isSafeInteger(o.placedSeq)||o.placedSeq<0||x.seq<o.placedSeq||
    !x.pairTimes.every(a=>pair(a)&&v.at-a[0]<=maxAge)||
    v.bookTime!==x.pairTimes[o.side][0]||v.received!==x.pairTimes[o.side][1])return false
 if(w.epoch!==x.epoch||!Number.isSafeInteger(w.seq)||w.seq!==x.seq+1||
    !pair(w.times)||!w.times.every(t=>Number.isSafeInteger(t)&&t>v.at&&t<=v.observedAt))return false
 if(!verifiedBook(x.books,x.step,o.side)||
    !isDeepStrictEqual(x.counts,x.books.map(book=>book.map(rows=>rows.length))))return false
 const asks=x.books[o.side][1].slice().sort((a,b)=>a[0]-b[0])
 const row={model:m.model,start:o.start,side:o.side}
 const outcome=execute(row,history,asks,d=>probe(d,o.order,o.rate,o.min))
 return outcome.reason===v.reason&&!outcome.fill&&outcome.ask===v.ask&&
   outcome.uncapped===v.uncapped&&isDeepStrictEqual(row.ownDepth,v.ownDepth)
}

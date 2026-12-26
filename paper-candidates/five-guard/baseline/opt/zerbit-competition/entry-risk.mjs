// Versioned entry filters. A rejected signal still consumes its original slot.
// All prices and sizes used for selection are known at the decision timestamp.
import {probe} from './paired-core.mjs'
export const version='entry-21.1'
export const windowMs=4*3600000, lossLimit=82.28
export function screening(r,levels){
 const large=r.leg==='big'||r.leg==='early', ask=levels?.[0]?.[0]
 if(![0,1].includes(r.side)||!Number.isFinite(r.sec)||r.sec<0||r.sec>=300||
    !Number.isFinite(ask)||ask<=0||ask>=1)return 'invalid'
 if(large&&(r.sec<60||r.sec>=150))return 'clock'
 if(ask<.20||large&&ask>=.40)return 'price'
 if(!large&&(!Number.isFinite(r.refGap)||r.refGap*(1-2*r.side)<-10))return 'distance'
 if(ask>r.order.maxPrice||!probe(levels,{...r.order,maxPrice:ask},r.rate,r.min).fill)return 'depth'
}
// Only the control ledger drives the risk gate. The competition scenarios
// must see exactly its decisions, irrespective of how much each one filled.
export class RiskWindow{
 constructor(){this.closed=new Map()}
 note(r,key='control'){
  const f=r[key]?.fill
  if(!f||!r.payouts||r.cashSkips?.includes(r.model))return
  const t=r.settledMs
  if(!Number.isSafeInteger(t))return
  const name=r.model??'near'
  if(!this.closed.has(name))this.closed.set(name,[])
  this.closed.get(name).push([t,r.payouts[r.side]*f.qty/1e6-f.cost])
 }
 assess(r,levels,active,key='control'){
  const reason=screening(r,levels)
  if(reason)return {version,reason}
  const name=r.model??'near',at=r.at
  const recent=(this.closed.get(name)??[]).filter(([t])=>t>at-windowMs)
  this.closed.set(name,recent)
  let net=0
  for(const [t,value] of recent)if(t<=at)net+=value
  let open=0
  for(const z of active){
   if(z.model!==r.model||z.payouts||z.at>at||z.cashSkips?.includes(z.model))continue
   const o=z[key]
   open+=!o||o.resting?z.reserve:o.fill?.cost??0
  }
  const ceiling=levels[0][0]
  const bound=(r.order.shares?ceiling*r.order.shares:r.order.dollars)*(1+r.rate)+.0001
  const gate={version,ceiling,net,open,bound}
  if(!Number.isFinite(open+net+bound)||open+bound-net>lossLimit+1e-8)gate.reason='budget'
  return gate
 }
}
// Fill-or-kill at the original ask. No hypothetical passive fills, no
// substitution of a future price if liquidity is lost during the delay.
export function protectedFill(row,offers,share=1){
 const p=row.entryRisk
 if(!p||p.reason||!(p.ceiling>0&&p.ceiling<=row.order.maxPrice&&share>0&&share<=1))
  return {reason:'entry_'+(p?.reason||'invalid')}
 const levels=share===1?offers:offers?.map(([px,n])=>[px,n*share])
 return probe(levels,{...row.order,maxPrice:p.ceiling},row.rate,row.min)
}

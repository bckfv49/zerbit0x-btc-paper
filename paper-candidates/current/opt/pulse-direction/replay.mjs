// Historical paper only. Separate accounts for each model and signal rule.
// A 50% depth counterfactual follows the same full-depth decisions as production.
import {RiskWindow,protectedFill} from '../zerbit-competition/entry-risk.mjs'
import {frame,score} from './signals.mjs'
export const shares=[1,.5,.1]
export function decision(r,feed){
 const {model,leg,at,start,side,sec,rate,min,order,reserve,initial,bid,prev,refGap}=r
 const s=start+Math.floor(sec)
 const t=model.endsWith('Fast')?Math.min(s,Math.floor((at-500)/1000)):s
 const known={model,leg,at,start,side,sec,rate,min,order,reserve,initial,bid,prev,refGap}
 const f=frame({start,t,at,...feed})
 const mask=score(known,f)
 if(!mask.control)throw Error('Missing decision book')
 // Single fixed-time projection, not a simultaneous two-leg bet. With a normal
 // spread, the two complementary probabilities cannot both clear the hurdle.
 if(model==='fixed')for(const k in mask)
  if(!['gaussian','shift','student','unscaled'].includes(k))delete mask[k]
 return {known,mask,f}
}
export class Paper {
 constructor(){this.risk=new RiskWindow();this.active=[];this.balance=4114;this.last=-Infinity}
 advance(at){
  if(at<this.last)throw Error('Replay out of order')
  this.last=at
  this.active=this.active.filter(z=>{
   if(z.observed<=at)z.control=z.actual
   if(z.settledMs>at||z.observed>at)return true
   z.payouts=z.won
   this.risk.note(z)
   const f=z.control.fill
   if(f)this.balance+=z.payouts[z.side]*f.qty/1e6-f.cost
   return false
  })
 }
 admit(known){
  this.advance(known.at)
  const entryRisk=this.risk.assess(known,known.initial,this.active)
  const pending=this.active.reduce((a,z)=>a+(z.control?(z.control.fill?.cost??0):z.reserve),0)
  if(this.balance<pending+known.reserve)entryRisk.reason='cash'
  return {...known,entryRisk}
 }
 settle(v,r){
  const d=r.depth[175]
  if(v.entryRisk.reason||!d||!r.payouts||!Number.isSafeInteger(r.settledMs)
     ||r.settledMs<=v.at||d.at!=null&&d.at!==v.at+175)throw Error('Invalid settlement')
  const observed=Math.max(v.at+175,d.observedAt??v.at+175)
  const results=shares.map(s=>protectedFill(v,d.valid?d.offers:undefined,s))
  this.active.push({model:v.model,at:v.at,side:v.side,reserve:v.reserve,observed,
    actual:results[0],won:r.payouts,settledMs:r.settledMs})
  return results
 }
}
export function replay(rows,feed,emit,inspect=()=>{}){
 const states=new Map(),fixed=new Set()
 for(const r of rows){
  const {known,mask,f}=decision(r,feed)
  inspect(known,mask,f)
  for(const [method,ok] of Object.entries(mask)){
   if(!ok||['consensus','futures','bybit'].includes(method)&&!mask.withPerps)continue
   const id=known.model+'/'+method
   if(!states.has(id))states.set(id,new Paper())
   const account=states.get(id)
   const v=account.admit(known)
   if(v.entryRisk.reason)continue
   if(v.model==='fixed'){
    const key=id+'/'+v.start
    if(fixed.has(key))throw Error('Both sides at fixed time')
    fixed.add(key)
   }
   const results=account.settle(v,r)
   results.forEach((result,i)=>emit(v,method,shares[i],result,r))
  }
 }
}

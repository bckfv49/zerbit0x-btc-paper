// Batch the same immutable offers for different competition shares. Caller
// still owns the cap, minimum, size, fee rate, eligibility and passive rules.
import {native,counters} from './engine.mjs'
export function computeBatch(scenarios,minLevels=128){
  if(!native)return ()=>null
  const byDelay=new Map()
  for(const [key,{delay,share}] of Object.entries(scenarios)){
    if(!byDelay.has(delay))byDelay.set(delay,{keys:[],fractions:[]})
    const group=byDelay.get(delay)
    group.keys.push(key);group.fractions.push(share)
  }
  for(const g of byDelay.values())g.fractions=new Float64Array(g.fractions)
  return (row,offers,delay)=>{
    const g=byDelay.get(delay)
    if(!offers?.length||offers.length<minLevels||!g||g.keys.length<2||row.model==='extra')return null
    const {order,rate,min}=row,partial=row.leg==='big'
    if(partial&&(order.shares!==50||order.maxPrice!==.46))return null
    const qty=order.shares??order.dollars
    if(!(Number.isFinite(qty)&&qty>0&&Number.isFinite(rate)&&Number.isFinite(min)))return null
    const params=new Float64Array([qty,+(order.shares!=null),order.maxPrice??1,rate,+partial])
    // No scenario can consume past the common cap. A miss falls back to the
    // normal probe for uncapped diagnostics, with the original full depth.
    let n=0
    while(n<offers.length&&offers[n][0]<=params[2]+1e-8)n++
    if(!n)return null
    const depth=new Float64Array(n*2)
    for(let i=0;i<n;i++){depth[i*2]=offers[i][0];depth[i*2+1]=offers[i][1]}
    const values=native.sweepBatch(depth,params,g.fractions)
    if(values.length!==g.keys.length*3)throw Error('invalid sweep result')
    counters.batches++
    const fills={}
    for(let j=0;j<g.keys.length;j++){
      const count=values[j*3],gross=values[j*3+1]
      if(!(count>0)||(!partial&&count+1e-8<min))continue
      const fee=Math.round(values[j*3+2]*1e5)/1e5
      fills[g.keys[j]]={qty:count,gross,fee,cost:gross+fee,price:gross/count}
    }
    return fills
  }
}

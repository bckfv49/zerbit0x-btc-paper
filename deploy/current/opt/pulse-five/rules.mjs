// Forward paper study. None of these functions can place an exchange order.
import {normcdf,fee} from './base/strategy.mjs'
export const names=Object.freeze({
 minute:'V3 + Gravia · 60с',
 clean:'Replica Fast · без ≤10¢',
 fav:'A1 Fav',
 late:'S1 Late',
 adaptive:'A1 Adaptive'
})
export const routes=Object.freeze({minute:['gravia-v3','v3Gravia'],clean:['fast-replica','replicaFast']})
export const takers=['fav','late','adaptive']
export const initial=4114,delay=175
export function exclude(id,r){
 if(!routes[id]||r.model!==routes[id][1]||!Number.isFinite(r.sec)||r.sec<0||r.sec>=300)throw Error('wrong route')
 if(id==='minute')return r.sec<60?'first_minute':null
 if(r.leg==='big')return null
 const ask=r.initial?.[0]?.[0]
 if(r.leg!=='small'||!(ask>0&&ask<1))return 'no_price'
 // Only the quote known when the signal fired. Never use a later fill price.
 return ask<=.1?'cheap_extra':null
}

export const spotLimit=2000,oracleLimit=4000
// Candle keys are right boundaries (ms). Exchange open times never stand for close times.
export class Tape{
 candles=new Map()
 reports=new Map()
 newest=0
 lastReport=0
 put(t,price,at){
  if(!(Number.isSafeInteger(t)&&t>0&&t%1000===0&&t<=at&&Number.isFinite(price)&&price>0))return false
  if(this.candles.has(t))return false
  this.candles.set(t,price)
  this.newest=Math.max(t,this.newest)
  return true
 }
 oracle(t,p,at){
  if(!(Number.isSafeInteger(t)&&t>0&&t%1000===0&&Number.isFinite(p)&&p>0&&Number.isSafeInteger(at)&&at>=t))return
  if(!this.reports.has(t))this.reports.set(t,{p,at})
  this.lastReport=Math.max(t,this.lastReport)
 }
 trim(at){
  for(const k of this.candles.keys())if(k<at-4500000)this.candles.delete(k)
  for(const k of this.reports.keys())if(k<at-750000)this.reports.delete(k)
 }
 mean(t,n){
  let sum=0
  for(let i=0;i<n;i++)sum+=this.candles.get(t-1000*i)
  return sum/n
 }
 volatility(t){
  if(this.vol?.t===t&&this.vol.threshold)return this.vol
  let sum=0,short=0,s300
  const older=[]
  for(let i=0;i<3900;i++){
   const k=t-i*1000
   const x=this.candles.get(k),prev=this.candles.get(k-1000)
   if(!x||!prev)break
   sum+=Math.log(x/prev)**2
   if(i===59)short=Math.sqrt(sum/60)
   if(i%300===299){
    if(i===299)s300=Math.sqrt(sum/300)
    else older.push(Math.sqrt(sum/300))
    sum=0
   }
  }
  if(!s300&&s300!==0)return null
  older.sort((a,b)=>a-b)
  // 75th percentile (nearest rank) of the preceding 12 disjoint 5-minute
  // windows ending BEFORE the current rolling window. All data is causal.
  const threshold=older.length===12?Math.max(.00005,older[8]):null
  return this.vol={t,s60:short,s300,threshold,sigma:Math.max(.000015,Math.hypot(short,s300)/Math.SQRT2)}
 }
 frame(start,now){
  const t=this.newest,open=start*1000,left=(open+300000-t)/1000
  if(now<open||now>=open+300000||t>now||now-t>spotLimit||left<=0||left>300)return {hold:'spot'}
  let u=t,report
  for(;now-u<=oracleLimit;u-=1000){
   const z=this.reports.get(u)
   if(z&&z.at<=now){report=z;break}
  }
  if(!report)return {hold:'oracle'}
  const vol=this.volatility(t)
  if(!vol)return {hold:'warmup'}
  const basis=report.p-this.mean(u,60)
  const spot=this.candles.get(t)+basis
  const k=this.reports.get(open),exact=!!k&&k.at<=now
  // Temporary estimate only while the exact anchor is in transit.
  if(!exact&&now-open>4000)return {hold:'anchor'}
  const K=exact?k.p:this.mean(open,60)+basis
  if(!Number.isFinite(K+spot)||K<=0||spot<=0)return {hold:'basis'}
  const avg=left>=60?spot:(this.mean(t,60-left)+basis)*(60-left)/60+spot*left/60
  const v=left>=60?left-40:left**3/10800
  const sd=Math.hypot(vol.sigma*spot*Math.sqrt(v),exact?0:8)
  const p=normcdf((avg-K)/Math.max(.02,sd))
  if(!Number.isFinite(p))return {hold:'missing'}
  return {...vol,spot,K,exact,u,basis,avg,p,left}
 }
}
const clamp=p=>Math.max(1e-8,Math.min(1-1e-8,p))
const logit=p=>Math.log(clamp(p)/(1-clamp(p)))
export function decision(id,frame,books,meta,at,used){
 const left=meta.start+300-at/1000
 if(left<2||left>300)return {hold:'time'}
 if(frame.hold)return {hold:frame.hold}
 const late=id==='late'
 // Only the two live A1 accounts. S1 and the independent AB tests are frozen.
 if(!late&&meta.start>=1797865200){
  if(!frame.exact||left>150)return {hold:'second_half'}
  if(used.count||used.spent>0)return {hold:'cycle_limit'}
 }
 if(late&&(left>150||!frame.exact))return {hold:frame.exact?'time':'need_exact'}
 if(id==='adaptive'&&(!frame.threshold||frame.s300<frame.threshold))return {hold:frame.threshold?'quiet':'history'}
 const {last,spent,count,waiting}=used
 if(waiting||at-last<1500)return {hold:'cooldown'}
 if(late&&count||spent>=(late?20:60)-1e-7)return {hold:'window_cap'}
 const {bid,ask}=books[0]
 if(!books.every(b=>b.ask>b.bid&&b.ask-b.bid<=.050000001&&b.ask<1&&b.bid>0))return {hold:'spread'}
 const w=.5*Math.min(1,left/60)
 const up=1/(1+Math.exp(-((1-w)*logit(frame.p)+w*logit((ask+bid)/2))))
 const lo=late ? .80 : .50,hi=late ? .95 : .80
 const choices=books.map(({ask:price},side)=>{
  const q=side?1-up:up
  return {price,q,side,edge:q-price-fee(price,1,meta.rate)}
 }).filter(v=>v.price>=lo&&v.price<=hi).sort((a,b)=>b.edge-a.edge)
 if(!choices.length)return {hold:'band'}
 const {side,price,q,edge}=choices[0]
 if(!(edge>=.03-1e-10))return {hold:'edge'}
 // Keep the friend's $1000 sizing reference independent of each $4114 ledger.
 const dollars=late?20:Math.floor(Math.min(25,60-spent,250*edge/(1-price))*100+1e-7)/100
 if(!(dollars>=1&&dollars/price>=meta.min))return {hold:'size'}
 let maxPrice=price
 for(let p=price+meta.tickSize;p<=hi+1e-9&&q-p-fee(p,1,meta.rate)>=.03-1e-10;p+=meta.tickSize)maxPrice=p
 return {side,ask:price,q,edge,order:{dollars,maxPrice:+maxPrice.toFixed(5)}}
}


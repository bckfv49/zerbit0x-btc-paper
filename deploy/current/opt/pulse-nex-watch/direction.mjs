import {select,plan} from './core/shadow-rules.mjs'
import {candidate,allowed} from './core/replica-rules.mjs'
import {RiskWindow,protectedFill} from './core/entry-risk.mjs'
import {normcdf} from './core/strategy.mjs'
import {priorAt,ready} from './depth.mjs'
export function skew(side){
 if(!side||side.bids.length<3||side.asks.length<3)return null
 const v=a=>a[0][1]+a[1][1]*.5+a[2][1]*.25
 const b=v(side.bids),a=v(side.asks)
 return (b-a)/(b+a)
}
export function sideOf(x,i){return i?x.down:x.up}
export const times=rtt=>({fixed:175,...(rtt>0&&rtt<=3000?{p50:50+rtt,p100:100+rtt,p150:150+rtt}:{})})
export function overshoot(dir,before,after,px0,px,anchor,sd){
 if(!before||!(px0>0&&px>0&&anchor>0&&sd>0))return null
 const mid=x=>(x.asks[0][0]+x.bids[0][0])/2
 const movement=mid(after)-mid(before)
 const fair=(1-2*dir)*(normcdf((px-anchor)/sd)-normcdf((px0-anchor)/sd))
 return {movement,fair,pass:movement<.01-1e-8||movement<=1.5*Math.max(0,fair)}
}
export class Spot {
 points=[];bars=[];anchors=new Map()
 tick(rx,p,t){
  if(!(p>0&&t>0&&rx>=t&&rx-t<=500))return
  this.points.push([rx,p,t]);if(this.points.length>12000)this.points.splice(0,2000)
 }
 at(rx){
  for(let i=this.points.length-1;i>=0;i--){
   const [r,p,t]=this.points[i]
   if(r<=rx)return rx-t<=500?p:null
  }
  return null
 }
 candle(t,c,at){
  const last=this.bars.at(-1)
  if(t<=last?.t||!(c>0)||!Number.isSafeInteger(t)||t%1000!==0||t>at)return false
  if(last&&t!==last.t+1000)this.bars=[]
  this.bars.push({t,c});if(this.bars.length>180)this.bars.shift()
  if(t%300000===0&&this.bars.length>=60)this.anchors.set(t/1000,this.bars.slice(-60).reduce((a,v)=>a+v.c,0)/60)
  for(const s of this.anchors.keys())if(s<t/1000-1800)this.anchors.delete(s)
  return at-t<=500&&this.bars.length>=7
 }
 sigma(){
  if(this.bars.length<31)return null
  let sum=0
  for(let i=1;i<=30;i++)sum+=(this.bars.at(-i).c-this.bars.at(-i-1).c)**2
  return Math.max(.000015*this.bars.at(-1).c,Math.sqrt(sum/30))
 }
}
export class Accounts {
 constructor(saved){
  this.risk=new RiskWindow();this.stats={};this.active=[]
  if(saved){
   this.risk.closed=new Map(saved.closed)
   this.stats=saved.stats
   this.active=saved.active
   for(const z of this.active)if(!z.control)this.finish(z,{reason:'restart'})
  }
 }
 state(){return {closed:[...this.risk.closed],stats:this.stats,active:this.active}}
 account(k){
  return this.stats[k]??={tries:0,fills:0,skips:{},pnl:0,peak:0,dd:0,settled:0,wins:0,fees:0,markets:0}
 }
 admit(row,k,levels){
  const r={...row,model:k}
  r.entryRisk=this.risk.assess(r,levels,this.active)
  if(r.entryRisk.reason)return null
  const a=this.account(k),reserved=this.active.filter(z=>z.model===k).reduce((s,z)=>s+(z.control?(z.control.fill?.cost??0):z.reserve),0)
  if(reserved+r.reserve>4114+a.pnl)return null
  a.tries++
  this.active.push(r);return r
 }
 finish(r,result){
  r.control=result
  const a=this.account(r.model)
  if(result.fill)a.fills++
  else a.skips[result.reason]=(a.skips[result.reason]??0)+1
 }
 settle(slug,winner,rx){
  const changes={}
  for(const r of this.active){
   if(r.slug!==slug)continue
   if(!r.control)this.finish(r,{reason:'unconfirmed'})
   const f=r.control.fill
   if(!f)continue
   r.payouts=winner?[0,1e6]:[1e6,0];r.settledMs=rx
   this.risk.note(r)
   const a=this.account(r.model)
   a.settled++;a.fees+=f.fee;a.wins+=Number(winner===r.side)
   changes[r.model]=(changes[r.model]??0)+(winner===r.side?f.qty:0)-f.cost
  }
  this.active=this.active.filter(r=>r.slug!==slug)
  for(const [k,v]of Object.entries(changes)){
   const a=this.account(k)
   a.pnl+=v;a.markets++;a.peak=Math.max(a.peak,a.pnl);a.dd=Math.max(a.dd,a.peak-a.pnl)
  }
  return changes
 }
}
export class Test {
 constructor(meta,ledger,log,history={}){
  this.m=meta;this.ledger=ledger;this.log=log;this.history=history;this.jobs=[];this.last=null
 }
 onEvent(x){
  if(x.type!=='gap'&&x.type!=='book')return
  const old=this.last
  this.last=x.type==='gap'?null:x
  if(this.jobs.length) this.jobs=this.jobs.filter(job=>{
   const {target,r}=job
   if(x.type==='gap'||!old)return this.end(job,{reason:'feed_gap'},x.rx)
   if(x.rx>target+500)return this.end(job,{reason:'late_proof'},x.rx)
   if(x.up.t<=target||x.down.t<=target)return true
   if(old.rx>target+500||old.up.epoch!==x.up.epoch||old.up.seq>=x.up.seq||
      Math.min(old.up.t,old.down.t)<r.at||Math.max(old.up.t,old.down.t)>target||
      target-Math.min(old.up.t,old.down.t)>500||x.rx<target)
     return this.end(job,{reason:'no_proof'},x.rx)
   return this.end(job,protectedFill(r,sideOf(old,r.side).asks,job.share),x.rx)
  })
 }
 end(job,result,rx){
  this.ledger.finish(job.r,result)
  this.log({type:'result',slug:this.m.slug,key:job.r.model,at:job.r.at,side:job.r.side,target:job.target,rx,result})
  return false
 }
 expire(rx){
  if(this.jobs.length)this.jobs=this.jobs.filter(j=>rx<=j.target+500||this.end(j,{reason:'timeout'},rx))
 }
 decide(t,at,spot,stream,rtt){
  const {start,end,slug,asset,period,rate,min}=this.m
  const sec=(t/1000-start)*300/period
  if(sec<0||sec>=300||at>=end*1000||at<t||at-t>500||!ready(stream?.last,at))return
  const now=stream.last,prev=priorAt(stream.history,at-300)
  const c=spot.bars.slice(-7)
  if(c.length!==7||c.at(-1).t!==t)return
  const p=c.at(-1).c,anchor=spot.anchors.get(start),scale=asset==='btc'?1:50000/p
  const move=1e4*(p/c[3].c-1)
  const vleg=select(sec,move)
  const candidates=vleg?[{leg:vleg,model:'v3',side:move>0?0:1}]:[]
  const candles=scale===1?c:c.map(x=>({c:x.c*scale}))
  for(const leg of ['big','small']){
   const a=candidate(leg,sec,candles)
   if(a)candidates.push({model:'replica',leg,...a})
  }
  for(const z of candidates){
   const {model,leg,side}=z,b=sideOf(now,side),prior=this.history[model+leg]??=[]
   const order=model==='v3'?plan(leg,sec,prior,b.asks,rate,min).order:
    allowed(leg,sec,prior)&&b.asks[0][0]<=z.cap?(leg==='big'?{shares:50,maxPrice:z.cap}:{dollars:5,maxPrice:z.cap}):null
   if(!order)continue
   prior.push(sec)
   const pre=prev&&sideOf(prev,side),old=skew(pre),cur=skew(b)
   const pair=old!==null&&cur!==null
   const flip=pair&&cur-old<=-.35
   const dt=end-at/1000,sigma=spot.sigma()
   const over=overshoot(side,pre,b,spot.at(at-300),spot.at(at),anchor,sigma&&sigma*Math.sqrt(Math.max(1,dt-40)))
   const base={slug,at,start,sec,side,leg,order,rate,min,refGap:anchor?(p-anchor)*scale:null,reserve:(order.dollars??23)*(1+rate)+.0001}
   const delays=times(rtt)
   const accepted=[]
   for(const [method,ok] of Object.entries({control:true,flip:!flip,matched:pair,strict:pair&&!flip,overMatched:!!over,overshoot:!!over?.pass})){
    if(!ok)continue
    for(const [regime,ms] of Object.entries(delays)){
     if(at+ms>=end*1000)continue
     for(const share of (regime==='fixed'?[1,.5,.1]:[1])){
      const k=[asset,period,model,method,regime,share].join('/')
      const r=this.ledger.admit(base,k,b.asks)
      if(!r)continue
      this.jobs.push({r,target:at+ms,share})
      accepted.push(k)
     }
    }
   }
   this.log({type:'signal',...base,model,secActual:t/1000-start,spotTime:t,anchor,p,now,prev,old,cur,flip,pair,over,delays,accepted})
  }
 }
}

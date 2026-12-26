import {binary,sameMarket,validTokens} from '../zerbit-competition/outcome.mjs'
// Forward only. Statistics are saved in the same SQLite transaction as the fills.
const horizons=[5,15,30]
const empty=()=>({n:0,miss:0,qty:0,bad:0,mark:0,move:0})
const r=x=>Math.round(x*1e6)/1e6
const short=m=>({slug:m.slug,end:m.end,condition:m.condition,tokens:m.tokens})
const valid=(m,now)=>m?.condition&&m.slug&&Number.isSafeInteger(m.end)&&validTokens(m.tokens)&&Number.isSafeInteger(now)&&now>=m.end*1000
export function wsWinner(m,v,now){
 if(!valid(m,now)||v?.event_type!=='market_resolved'||v.market!==m.condition||
    ('closed' in v&&v.closed!==true)||('accepting_orders' in v&&v.accepting_orders!==false)||
    ('market_slug' in v&&v.market_slug!==m.slug))return null
 if(typeof v.timestamp!=='number'&&!(typeof v.timestamp==='string'&&/^\d+$/.test(v.timestamp)))return null
 const ms=Number(v.timestamp)
 if(!Number.isSafeInteger(ms)||ms<m.end*1000||ms>now+500||now-ms>120000)return null
 const lists=['assets_ids','asset_ids'].filter(k=>Object.hasOwn(v,k))
 if(!lists.length||lists.some(k=>!validTokens(v[k])||!m.tokens.every(t=>v[k].includes(t))))return null
 const w=m.tokens.indexOf(v.winning_asset_id)
 return (w===0||w===1)&&v.winning_outcome===(w?'Down':'Up')?w:null
}
export function clobWinner(m,v,now){
 if(!valid(m,now)||v?.condition_id!==m.condition||v.market_slug!==m.slug||
    v.closed!==true||v.accepting_orders!==false||!Array.isArray(v.tokens)||v.tokens.length!==2)return null
 const t=['Up','Down'].map(label=>v.tokens.find(a=>a?.outcome===label))
 if(t.some((x,i)=>!x||x.token_id!==m.tokens[i]))return null
 const i=binary(t.map(x=>x.price))
 return i!==null&&t[i].winner===true&&t[1-i].winner===false?i:null
}
// Isolated recovery after disconnection. Never infer a payout from a quote or TWAP.
export async function recover(m){
 const res=await fetch('https://clob.polymarket.com/markets/'+m.condition,{
  signal:AbortSignal.timeout(3500),redirect:'error',cache:'no-store'})
 if(!res.ok||Number(res.headers.get('age'))>2)return null
 return clobWinner(m,await res.json(),Date.now())
}
export function closingSide(tape,m,now){
 const a=tape.reports.get(m.start*1000),b=tape.reports.get(m.end*1000)
 if(!a||!b||a.at>now||b.at>now||!Number.isFinite(a.p)||!Number.isFinite(b.p)||
   a.p<=0||b.p<=0||now<m.end*1000||now>=(m.end+37)*1000)return null
 return b.p>=a.p?0:1
}
function quote(channels,s,side,now,target=0){
 const c=channels.get(s),b=c?.book
 if(!b||c.invalid||c.closed||c.req.end*1000<=now||!b.ready(now)||b.age(now)>500)return null
 const level=b.books[side]
 // A quote from before the requested horizon must not count as a measurement.
 if(!level||level.rx<target||level.t<target||level.rx>now||level.t>now)return null
 return (level.bid+level.ask)/2
}
function collateral(){
 return {open:{},n:0,cost:0,net:0,qty:0,sold:0,time:0,dollarMs:0,oneSide:0}
}
export class Quality{
 constructor(store,channels,now){
  this.store=store
  this.channels=channels
  const saved=store.db.prepare("select v from meta where k='quality_v1'").get()?.v
  this.s=saved?JSON.parse(saved):{start:now,marks:{},todo:[],split:collateral(),payouts:{},releases:{ws:0,clob:0}}
  if(!saved&&store.a.split){
   const q=store.db.prepare("SELECT slug,ms,kind,data FROM events WHERE id='split' and kind in ('split','fill','resolve') ORDER BY seq")
   for(const e of q.iterate())this.splitEvent(e.slug,e.ms,e.kind,JSON.parse(e.data))
  }
  store.metrics=this
  this.dirty=true
 }
 persist(){
  if(!this.dirty)return
  this.store.putmeta.run('quality_v1',JSON.stringify(this.s))
  this.dirty=false
 }
 splitEvent(slug,ms,k,v){
  const a=this.s.split
  if(k==='split')a.open[slug]={q:v.q,t:ms,sales:[0,0]}
  const p=a.open[slug]
  if(!p)return
  if(k==='fill'&&v.sell)p.sales[v.side]+=v.q
  if(k==='resolve'){
   a.n++;a.cost+=p.q;a.qty+=2*p.q;a.sold+=p.sales[0]+p.sales[1]
   a.oneSide+=Number(p.sales.filter(x=>x>0).length===1)
   a.net=r(a.net+v.net)
   a.time+=ms-p.t;a.dollarMs+=p.q*(ms-p.t)
   delete a.open[slug]
  }
  this.dirty=true
 }
 observe(id,p,ms,k,v){
  if(id==='split'&&['split','fill','resolve'].includes(k))this.splitEvent(p.slug,ms,k,v)
  if(k==='resolve'){
   const release=this.credit||this.s.payouts[p.slug]
   if(release){v.source=release.source;v.confirmed=release.at}
  }
  if(k!=='fill'||!v.maker)return
  const mid=quote(this.channels,p.slug,v.side,ms)
  const a=this.s.marks[id]??={5:empty(),15:empty(),30:empty()}
  v.mid=mid
  for(const h of horizons){
   if(mid==null||ms+h*1000>=p.end*1000)a[h].miss++
   else this.s.todo.push({id,h,slug:p.slug,t:ms+h*1000,mid,price:v.price,side:v.side,sign:v.sell?-1:1,q:v.q})
  }
  this.dirty=true
 }
 measure(now){
  if(!this.s.todo.length)return
  this.s.todo=this.s.todo.filter(d=>{
   if(now<d.t)return true
   const age=now-d.t
   const mid=age<=500?quote(this.channels,d.slug,d.side,now,d.t):null
   if(mid==null&&age<=500)return true
   const a=this.s.marks[d.id][d.h]
   if(mid==null)a.miss++
   else{
    a.n++;a.qty+=d.q
    const signed=d.sign*(mid-d.mid)
    a.move+=d.q*signed
    a.mark+=d.q*d.sign*(mid-d.price)
    if(signed< -1e-8)a.bad+=d.q
   }
   this.dirty=true
   return false
  })
 }
 report(id,now){
  const out={from:this.s.start,marks:{}}
  for(const h of horizons){
   const x=this.s.marks[id]?.[h]||empty()
   out.marks[h]={n:x.n,miss:x.miss,vol:r(x.qty),move:x.qty?r(100*x.move/x.qty):null,
    mark:x.qty?r(100*x.mark/x.qty):null,bad:x.qty?r(100*x.bad/x.qty):null}
  }
  if(id==='split'){
   const a=this.s.split
   out.capital={closed:a.n,oneSide:a.oneSide,returned:a.cost,net:a.net,
    sold:a.qty?r(100*a.sold/a.qty):null,roi:a.cost?r(100*a.net/a.cost):null,
    duration:a.n?r(a.time/a.n/1000):null,hours:r(a.dollarMs/3600000),
    hourly:a.dollarMs?r(a.net*3600000/a.dollarMs*100):null,
    perIssue:a.n?r(a.net/a.n):null,open:Object.keys(a.open).length,
    age:Math.max(0,...Object.values(a.open).map(z=>Math.floor((now-z.t)/1000)))}
  }
  return out
 }
 confirm(m,w,source,now){
  if(![0,1].includes(w)||now<m.end*1000||this.s.payouts[m.slug])return false
  const open=Object.values(this.store.a).some(a=>{
   const p=a.markets[m.slug]
   return sameMarket(p,m)&&!p.unknownOrders?.length&&(p.executions||p.split)
  })
  if(!open)return false
  const lag=this.store.a.split?.markets[m.slug]?.split?5000:0
  this.s.payouts[m.slug]={m:short(m),w,source,at:now,after:now+lag}
  this.dirty=true
  return true
 }
 release(now){
  for(const [slug,z] of Object.entries(this.s.payouts)){
   const keep=now<z.after
   if(keep&&z.others)continue
   if(keep)z.others=true
   else{this.s.releases[z.source]++;delete this.s.payouts[slug]}
   this.credit=z
   this.dirty=true
   this.store.finish(z.m,z.w,now,keep)
   this.credit=null
  }
 }
}

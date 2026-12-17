import {deliver} from '../opt/zerbit-competition/delivery.mjs'
// Read-only estimate of new connection setup. No paper accounting.
import {MarketFeeds} from '../opt/zerbit-competition/market-feeds.mjs'
import {wireInfo} from '../opt/zerbit-competition/wire.mjs'
const now=Date.now,noop=()=>{}
const opt={limit:500,dual:false,fault:noop,relay:null,onPrint:noop,onClose:noop,printsOnly:true,transport:'rust'}
const create=()=>new MarketFeeds(opt)
const base=new MarketFeeds({...opt,dual:true,third:true,standby:true})
// Only test against a single continuous reference in this isolated experiment.
base.lanes.pop()
base.third=false
base.dual=false

const windowAt=t=>Math.floor(t/300000)*300
const get=async start=>{
 const slug='btc-updown-5m-'+start
 const res=await fetch('https://gamma-api.polymarket.com/events/slug/'+slug,{signal:AbortSignal.timeout(4500)})
 const m=(await res.json()).markets.find(x=>x.slug===slug)
 const tokens=m.positionIds??JSON.parse(m.clobTokenIds)
 if(!m.acceptingOrders||m.closed||tokens.length!==2)throw Error('closed')
 return {start,tokens,condition:m.conditionId}
}
let meta,loadAt=0,next=0
setInterval(()=>{
 const at=now()
 if(windowAt(at)!==meta?.start){
  if(at>loadAt){loadAt=at+5000;get(windowAt(at)).then(x=>meta=x).catch(noop)}
  return
 }
 base.tick(meta,at)
 const p=base.select(at)

 if(at<next||!p?.ready(at)||windowAt(at+1000)!==meta.start||at<next+9800&&p.age(at)<100)return
 if(!base.arm(at))return
 next=at+3000
 const spare=base.spare, b=spare.book
 const item={at,age:p.age(at),uptime:at-spare.opened}
 for(const ms of [175,350]){
   base.release(p).add(p,0,at,ms,false,r=>item['orig'+ms]=r.reason??r.seq)
   spare.release.add(b,0,at,ms,false,r=>item['reserve'+ms]=r.reason??r.seq)
   deliver(base,p,0,at,ms,false,(r,x)=>{item['result'+ms]=r.reason??r.seq;item['source'+ms]=x.lane},undefined,true)
 }
 const watch=setInterval(()=>{if(b.synced(now())){item.first=now()-at;clearInterval(watch)}},3)
 setTimeout(()=>{clearInterval(watch);spare.release.cancel(now());base.spare.hold=0;console.log(JSON.stringify(item))},890)
},75)
setInterval(()=>console.log(JSON.stringify({stats:base.describe(now()),wire:wireInfo()})),15000)

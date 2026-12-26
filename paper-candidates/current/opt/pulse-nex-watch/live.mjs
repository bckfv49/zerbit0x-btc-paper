const fiveOnly=process.env.PULSE_KEEP_FIVE==='1'
import fs from 'node:fs'
import {join} from 'node:path'
import {performance,monitorEventLoopDelay} from 'node:perf_hooks'
import {Journal} from './storage.mjs'
import {Stream,market,verdict} from './depth.mjs'
import {Accounts,Test,Spot} from './direction.mjs'
import {Lab} from './lab.mjs'
import {connect,sources} from './sources.mjs'
const dir=process.env.STATE_DIRECTORY
if(!dir)throw Error('Missing isolated state directory')
const file=join(dir,'paper.json'),saved=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null
const log=new Journal(dir),start=Date.now(),accounts=new Accounts(saved?.accounts)
const groups=new Map(),settling=new Map(),fetching=new Map(),seen=saved?.seen??{},pending=saved?.pending??{}
const spots={btc:new Spot(),eth:new Spot()},errors={},lag=monitorEventLoopDelay({resolution:25})
lag.enable()
const inc=(obj,k)=>obj[k]=(obj[k]||0)+1
const stats={captureOnly:fiveOnly,paper:true,start,version:2,errors,old:saved?.start??null,complete:0,skips:0}
const openNames=['zerbit-competition','pulse-traders','pulse-ab','pulse-nex-watch']
const put=record=>log.append('decisions',record)
const persist=()=>log.json('paper.json',{start,accounts:accounts.state(),pending,seen})
function getResource(n){
 const d='/sys/fs/cgroup/system.slice/'+n+'.service/'
 try{return {bytes:Number(fs.readFileSync(d+'memory.current','utf8')),cpuUs:Number(fs.readFileSync(d+'cpu.stat','utf8').match(/usage_usec (\d+)/)[1])}}catch{return null}
}
function saveStats(){
 const now=Date.now(),resources=Object.fromEntries(openNames.map(n=>[n,getResource(n)]))
 const delay={p99:lag.percentile(99)/1e6,max:lag.max/1e6};lag.reset()
 const external=Object.fromEntries(Object.entries(exchanges).map(([k,{stats,link}])=>[k,{...link.stats,...stats}]))
 const live=Object.fromEntries([...groups].map(([slug,g])=>[slug,{...g.counts,ws:g.link.stats,ping:g.ping,lab:g.lab?.summary()??null,sequence:g.stream?.last?.up?.seq}]))
 const h={...stats,now,live,external,delay,resources,cache:log.stats,open:accounts.active.length,waiting:Object.keys(pending).length,accounts:accounts.stats}
 log.json('status.json',h)
 if(!stats.resourceAt||now-stats.resourceAt>29000){
  log.append('resources',{now,resources,delay,cache:log.stats,external,markets:[...groups.values()].map(g=>[g.m.slug,g.link.stats,g.counts,g.ping])})
  stats.resourceAt=now
 }
}
async function get(slug){
 const r=await fetch('https://gamma-api.polymarket.com/events/slug/'+encodeURIComponent(slug),{redirect:'error',signal:AbortSignal.timeout(6000)})
 if(!r.ok)throw Error('gamma_'+r.status)
 return await r.json()
}
function run(m){
 const {slug,end,start:s}=m
 const rx=Date.now(),partial=rx>s*1000
 const g={m,lab:fiveOnly?null:new Lab(),counts:{},partial,stream:null,first:rx}
 groups.set(slug,g)
 pending[slug]={m,partial,started:rx}
 const meta={...m,type:'meta',rx,partial}
 g.lab?.push(meta);log.message(meta);log.append('samples',meta)
 const a=seen[slug]??={}
 if(!fiveOnly)g.sim=new Test(m,accounts,put,a)
 const receive=x=>{
  g.lab?.push(x);g.sim?.onEvent(x)
  inc(g.counts,x.type)
  if(x.type!=='book')log.message(x)
  else {
   const {up:u,down:d}=x
   log.message(['B',x.rx,slug,u.t,d.t,u.epoch,u.seq,u.bids,u.asks,d.bids,d.asks,m.tickSize,u.received,d.received])
   g.last=x.rx
  }
  if(x.type==='gap')inc(g.counts,x.reason)
 }
 let sent=0
 g.link=connect('wss://ws-subscriptions-clob.polymarket.com/ws/market',w=>{
  g.stream=new Stream(m,receive)
  w.send(JSON.stringify({type:'market',assets_ids:m.tokens,initial_dump:true,custom_feature_enabled:true}))
  sent=performance.now();w.send('PING')
 },(txt,rx)=>{
  if(txt==='PONG'){
   if(sent){
    const ms=Math.ceil(performance.now()-sent);sent=0
    if(ms>0&&ms<=3000){g.ping=ms;g.pingAt=rx}else g.ping=null
    log.message(['P',rx,slug,ms])
    log.append('rtt',{rx,slug,ms})
   }
   return
  }
  if(rx>=end*1000)return
  const p=JSON.parse(txt)
  for(const x of Array.isArray(p)?p:[p]){
   const cursors=x.price_changes?.map(y=>[m.tokens.indexOf(y.asset_id),y.epoch,y.seq])
   log.message(['E',rx,slug,+x.timestamp,x.event_type,cursors??[m.tokens.indexOf(x.asset_id),x.epoch,x.seq]])
   if(x.event_type==='price_change'||x.event_type==='book'){
    const age=rx-Number(x.timestamp)
    inc(g.counts,age<0?'future':age>1000?'over1s':age>500?'over500':age>100?'over100':'under100')
   }
   g.stream.feed(x,rx)
  }
 },reason=>{
   g.stream?.reset(Date.now(),reason);g.stream=null;g.ping=null
   log.message(['X',Date.now(),slug,reason])
 },w=>{
   if(!sent||performance.now()-sent>15000){
    sent=performance.now();w.send('PING')
   }
 },20000)
 persist()
}
const exchanges=sources(log,spots,(sym,t,rx,spot)=>{
 for(const g of groups.values()){
  if(g.m.asset!==sym||t<g.m.start*1000||rx>=g.m.end*1000||g.partial)continue
  inc(g.counts,'closes')
  if(!g.stream?.last){inc(g.counts,'noBook');continue}
  const ping=rx-g.pingAt<13000?g.ping:null
  g.sim?.decide(t,rx,spot,g.stream,ping)
 }
})
function closeMarket(g,rx){
 const {slug}=g.m
 g.link.close()
 // Any unresolved intent at the close is a miss. Never synthesize a trade.
 g.sim?.onEvent({type:'gap',rx,slug,reason:'end'})
 const lab=g.lab?.summary()??null
 log.append('samples',{type:'end',rx,slug,lab,counts:g.counts,partial:g.partial,ws:g.link.stats})
 settling.set(slug,g.lab);groups.delete(slug);delete seen[slug];persist()
}
async function settle(slug){
 const p=pending[slug],now=Date.now()
 if(now<p.m.end*1000+12000||now<(p.next??0)||p.busy)return
 p.next=now+(now-p.m.end*1000>300000?60000:12000)
 p.busy=true
 try{
  const result=verdict(p.m,await get(slug))
  if(result==null)return
  const rx=Date.now(),event={type:'resolved',rx,slug,winner:result}
  const lab=settling.get(slug)
  lab?.push(event)
  const changes=accounts.settle(slug,result,rx)
  log.append('settled',{...event,changes,partial:p.partial,lab:lab?.summary()??null,incompleteLab:!lab})
  log.message(event)
  settling.delete(slug);delete pending[slug];delete seen[slug];stats.complete++;persist()
 }catch{inc(errors,'settle')}
 finally{delete p.busy}
}
for(const p of Object.values(pending))delete p.busy
async function open(req){
 const {slug}=req
 if(groups.has(slug)||Date.now()<(fetching.get(slug)??0))return
 fetching.set(slug,Date.now()+12000)
 try{
  const m=market(req,await get(slug))
  if(Date.now()>=m.end*1000||groups.has(slug))return
  // After restart never re-place an existing market's maker orders.
  if(pending[slug]){
   if(!fiveOnly||pending[slug].m.condition!==m.condition)return
  }
  run(m)
 }catch(e){inc(errors,['inactive','metadata'].includes(e.message)?e.message:'metadata_http')}
}
function poll(){
 const rx=Date.now(),sec=Math.floor(rx/1000)
 for(const g of groups.values())if(sec>=g.m.end)closeMarket(g,rx)
 for(const slug of Object.keys(pending))settle(slug)
 for(const [key,t]of fetching)if(rx-t>60000)fetching.delete(key)
 for(const key of settling.keys())if(rx-pending[key].m.end*1000>3*3600000)settling.delete(key)
 for(const period of [300,900])for(const asset of ['btc','eth']){
  const current=Math.floor(sec/period)*period
  for(const start of [current,current+period]){
   const slug=asset+'-updown-'+period/60+'m-'+start
   if(start<=sec+12&&(fiveOnly||!pending[slug]))open({asset,period,start,end:start+period,slug})
  }
 }
}
setInterval(()=>{for(const g of groups.values()){g.stream?.tick(Date.now());g.sim?.expire(Date.now())}},100)
setInterval(()=>{log.flush();poll()},1000)
setInterval(()=>{log.check();persist();saveStats()},5000)
poll()
process.on('SIGTERM',()=>{
 for(const g of groups.values())g.link.close()
 for(const {link} of Object.values(exchanges))link.close()
 persist();log.flush()
 process.exitCode=0
 setTimeout(()=>process.exit(0),100).unref()
})

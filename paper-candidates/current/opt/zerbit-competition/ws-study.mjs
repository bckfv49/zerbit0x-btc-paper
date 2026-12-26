// Isolated public-data experiment. Both sockets observe the same active market.
// One short simultaneous sample per quarter hour, including outages in coverage.
import fs from 'node:fs'
import {randomInt} from 'node:crypto'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {pathToFileURL} from 'node:url'
import {Books} from './nex-book.mjs'

const url='wss://ws-subscriptions-clob.polymarket.com/ws/market'
const dir=process.env.STATE_DIRECTORY
const interval=900000, duration=75000, now=Date.now
const wait=ms=>new Promise(r=>setTimeout(r,ms))
function histogram(){
  const bins=new Uint32Array(40003)
  let n=0,clipped=0
  return {
    add(x){
      if(!Number.isFinite(x))return
      const k=Math.round(x)+20001
      if(k<1||k>=40002)clipped++
      bins[Math.max(0,Math.min(40002,k))]++;n++
    },
    summary(){
      function pct(p){
        let left=Math.ceil(n*p)
        if(!left)return null
        for(let i=0;i<bins.length;i++)if((left-=bins[i])<=0)return i-20001
      }
      return {n,clipped,p10:pct(.1),p50:pct(.5),p95:pct(.95),p99:pct(.99)}
    }
  }
}
export function matcher(limit=40000){
  const cache=[new Map(),new Map()],hist=histogram()
  let firstA=0,firstB=0
  const evicted=[0,0]
  return {
    seen(i,key,at){
      const other=cache[1-i],own=cache[i]
      if(other.has(key)){
        const d=(at-other.get(key))*(i?1:-1)
        if(d>0)firstA++
        if(d<0)firstB++
        hist.add(d);other.delete(key)
      }else if(!own.has(key)){
        if(own.size>=limit){own.delete(own.keys().next().value);evicted[i]++}
        own.set(key,at)
      }
    },
    summary(){return {bMinusA:hist.summary(),firstA,firstB,evicted,unmatched:cache.map(x=>x.size)}}
  }
}
async function trial(WS,slot){
 const record={slot,requested:now(),control:slot%5===3,first:randomInt(2),custom:!!(slot%2)}
 const start=Math.floor(now()/300000)*300
 const slug='btc-updown-5m-'+start
 const res=await fetch('https://gamma-api.polymarket.com/events/slug/'+slug,{signal:AbortSignal.timeout(6000)})
 if(!res.ok)throw Error('metadata_http')
 const m=(await res.json()).markets.find(r=>r.slug===slug)
 const tokens=m.positionIds??JSON.parse(m.clobTokenIds)
 if(!m.acceptingOrders||m.closed||!Array.isArray(tokens)||tokens.length!==2||tokens[0]===tokens[1]||
   !tokens.every(t=>typeof t==='string'&&/^\d+$/.test(t))||!/^0x[0-9a-f]{64}$/i.test(m.conditionId))throw Error('metadata')
 const meta={tokens,condition:m.conditionId},match=matcher()
 const cpu=process.cpuUsage(),loop=monitorEventLoopDelay({resolution:10})
 record.start=start;record.from=now()
 const end=Math.min(record.from+duration,(start+300)*1000-250)
 const lanes=[]
 let ended=false,checks=0,bothReady=0
 function lane(i){
   const useWS=i===1&&!record.control
   const data={client:useWS?'ws':'native',opens:0,errors:0,closes:{},gaps:0,invalid:0,
     messages:0,bytes:0,fresh:0,downtimeMs:0},lag=histogram(),age=histogram()
   let s,b,opened=0,connected=0,next=0,last=0,ping=0,prev=0,epoch
   function close(code,t){
     const old=s
     if(!old)return
     if(connected)data.downtimeMs-=t-connected
     s=b=null;connected=0;next=t+1500
     if(code)data.closes[code]=(data.closes[code]||0)+1
     try{old.close()}catch{}
   }
   function connect(t){
     if(ended||t>=end-500)return
     const w=s=useWS?new WS(url):new WebSocket(url)
     b=new Books(meta);opened=ping=t;last=0;data.opens++
     w.onopen=()=>{
       if(w!==s)return
       connected=now()
       w.send(JSON.stringify({type:'market',assets_ids:tokens,custom_feature_enabled:record.custom}))
     }
     w.onerror=()=>{if(w===s)data.errors++}
     w.onclose=e=>{if(w===s)close(String(e.code),now())}
     w.onmessage=e=>{
       if(w!==s||e.data==='PONG')return
       const at=now()
       if(at>=end)return
       data.messages++;data.bytes+=e.data.length
       try{
         const raw=JSON.parse(e.data)
         for(const x of Array.isArray(raw)?raw:[raw]){
           if(x.event_type!=='book'&&x.event_type!=='price_change')continue
           b.read(x,at);last=at
           if(x.event_type!=='price_change')continue
           let changed=false
           // One market + one chosen token per trial. Never pair across epochs.
           for(const r of x.price_changes){
             if(r.asset_id!==tokens[0]||!r.epoch||!Number.isSafeInteger(r.seq))continue
             if(epoch===r.epoch&&r.seq<=prev)continue
             epoch=r.epoch;prev=r.seq
             match.seen(i,r.epoch+':'+r.seq,at);changed=true
           }
           if(changed)lag.add(at-Number(x.timestamp))
         }
       }catch(err){
         if(err.message==='nex_gap')data.gaps++
         else data.invalid++
         close('invalid',at)
       }
     }
   }
   return {connect,poll(t){
     if(!s&&t>=next)connect(t)
     if(!s)return false
     if(t-(last||opened)>12000){close('idle',t);return false}
     if(t-ping>8000&&s.readyState===1){ping=t;s.send('PING')}
     const v=b.age(t)
     if(v!=null)age.add(v)
     const ok=!!b.cursors[0]&&b.ready(t)
     if(ok)data.fresh++
     return ok
   },finish(t){
     close(null,t);data.downtimeMs+=t-record.from
     return {...data,age:age.summary(),lag:lag.summary()}
   }}
 }
 loop.enable()
 try{
   lanes.push(lane(0),lane(1))
   lanes[record.first].connect(now());lanes[1-record.first].connect(now())
   while(now()<end){
     const t=now()
     const a=lanes[0].poll(t),b=lanes[1].poll(t)
     checks++;if(a&&b)bothReady++
     await wait(50)
   }
 }finally{
   ended=true;record.until=now()
   record.lanes=lanes.map(l=>l.finish(record.until))
   loop.disable()
 }
 const use=process.cpuUsage(cpu)
 return {...record,checks,bothReady,expectedChecks:Math.floor((end-record.from)/50),...match.summary(),
   loop99:loop.percentile(99)/1e6,rss:process.memoryUsage().rss,cpuMs:Math.round((use.user+use.system)/1000)}
}
function save(r){
 const name=dir+'/status'
 fs.writeFileSync(name+'.tmp',JSON.stringify(r)+'\n',{mode:0o600})
 fs.renameSync(name+'.tmp',name+'.json')
}
async function main(){
 if(!dir)throw Error('missing study directory')
 const {default:WS}=await import('/opt/zerbit-chain/node_modules/ws/wrapper.mjs')
 let prior
 if(fs.existsSync(dir+'/status.json'))prior=JSON.parse(fs.readFileSync(dir+'/status.json'))
 for(;;){
   const t=now(),slot=Math.floor(t/interval)
   if(prior?.slot===slot){
     await wait(Math.min(60000,(slot+1)*interval-t+500))
     continue
   }
   // Spread samples over the 5-minute market. A service restart cannot duplicate a trial.
   const offset=(slot%3)*300000+5000+((slot*7919)%205000)
   if(prior&&t-slot*interval<offset){await wait(slot*interval+offset-t);continue}
   if(t%300000>300000-duration-9000){await wait(301000-t%300000);continue}
   save({slot,started:now(),running:true})
   let result
   try{result=await trial(WS,slot)}
   catch{result={slot,error:'trial_failed',until:now()}}
   fs.appendFileSync(dir+'/pairs-'+new Date().toISOString().slice(0,10)+'.jsonl',JSON.stringify(result)+'\n',{mode:0o600,flush:true})
   save(result);prior=result
 }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await main()

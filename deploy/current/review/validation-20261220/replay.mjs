// Frozen test. Never import development results or impute failed orders.
import {parse,december,unzip,scan} from './book.mjs'
import {ARCHIVE,zipText,takerRate} from './market-input.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import {configs,verdict} from '../../opt/pulse-focus/rules.mjs'
import {candidate,allowed} from '../../opt/zerbit-competition/replica-rules.mjs'
import {plan,select} from '../../opt/zerbit-competition/shadow-rules.mjs'
import {features} from '../../opt/zerbit-competition/shadow-oracle.mjs'
import {TradeWindow} from '../../opt/zerbit-competition/trade-window.mjs'
import {candle} from '../../opt/zerbit-competition/replica-feed.mjs'
import {asSell} from '../../opt/zerbit-competition/prints.mjs'
import {cross,onPrint} from '../../opt/zerbit-competition/competition.mjs'
import {probe} from '../../opt/zerbit-competition/paired-core.mjs'
import {resolve} from 'node:path'
const here=fileURLToPath(new URL('.',import.meta.url))
const dir=resolve(process.env.PULSE_WORK,'pulse-holdout20')+'/',arc=dir+'../pulse-momentum-16/'
const output=resolve(process.env.PULSE_REPLAY_OUTPUT || here+'results')+'/'
fs.mkdirSync(output,{recursive:true})
const manifest=JSON.parse(fs.readFileSync(here+'audited.json'))
for(const [n,h] of Object.entries(manifest.files))assert.equal(createHash('sha256').update(fs.readFileSync(here+'../../opt/'+n)).digest('hex'),h)
const lag=manifest.lag,min=5
const fastLag=157,kLag=175
const marketDetails=new Map(JSON.parse(fs.readFileSync(ARCHIVE+'/markets.json')).map(m=>[m.start,m]))
export function loadTwap(d,prev){
 const reports=new Map()
 for(const day of [prev,d].filter(Boolean)){
  const dec=day==='12-09',fresh=+day.slice(-2)<=14&&!dec
  const lines=dec?gunzipSync(fs.readFileSync(ARCHIVE+'/dec09/BTCUSD-twap60s-prices-2026-12-09.csv.gz')).toString().trim().split(/\r?\n/).slice(1):
    fs.readFileSync((fresh?dir+'fresh/':ARCHIVE+'/aug/')+'2026-'+day+'-BTCUSD.csv','utf8').trim().split(/\r?\n/)
  for(const l of lines){
   const v=l.split(','),t=+v[0],rx=+v[dec?4:1],p=dec?+v[1]:Number(v[2])/1e18
   if(Number.isInteger(t)&&Number.isInteger(rx)&&rx>=t&&p>0&&(!reports.has(t)||rx<reports.get(t).rx))reports.set(t,{rx,p})
  }
 }
 return reports
}
function gate(oracle,r,f){
 return f&&features(oracle,{start:r.start,at:r.at-r.start*1000,side:r.side,0:{fill:f}},false).edge===true
}
const ids={replica:'rep',v3:'v3',replicaFast:'repFast',v3Fast:'v3Fast',replicaGravia:'repG',v3Gravia:'v3G'}
async function run(d){
 const date='2026-'+d,zero=Date.parse(date+'T00:00Z')/1000,dd=d.slice(-2),dec=d==='12-09',fresh=+dd<=14&&!dec
 const prefix=resolve(process.env.PULSE_DENSE_DIR||output,'dense-'+dd)+'/'
 const sales=dec?null:JSON.parse(fs.readFileSync(output+'prints-'+dd+'.json'))
 const dayFiles=fs.readdirSync(dec?ARCHIVE+'/dec09/unthinned':prefix).filter(n=>n.endsWith(dec?'.gz':'.binz')).sort()
 assert(dayFiles.length>0,'No input books for '+date)
 const byStart=new Map(dayFiles.map(f=>[+f.split('.')[0],[]]))
 const stats={d,markets:0,ticks:0,gaps:0,mismatch:0,overlap:0,disagree:0,invalid:0,evts:0,signals:0,proof:0,truth:0,other:0}
 const oracle=loadTwap(d,dec||dd==='15'||dd==='08'?null:'08-'+String(+dd-1).padStart(2,'0'))
 const raw=dec?await december():null,win=new TradeWindow(),closes=[],price=new Map()
 let k=0
 function sample(ts,at,c,fast){
  const s=Math.floor(ts/300000)*300,sec=(ts-1000*s)/1000,arr=byStart.get(s)
  if(!arr||!c[0]||sec<10||sec>285)return
  const change=1e4*(c[6].c/c[3].c-1),leg=select(sec,change),big=candidate('big',sec,c),small=candidate('small',sec,c)
  if(!leg&&!big&&!small)return
  arr.push({sec,at,leg,big,small,change,fast});stats.evts++
 }
 const kl=zipText(fs.readFileSync((fresh?dir+'fresh/':ARCHIVE+'/spot/')+'BTCUSDT-1s-'+date+'.zip'))
 for(const l of kl.trim().split('\n')){
  const v=l.split(','),t=Math.floor(+v[0]/1e6)*1000
  assert.equal(t,(zero+k)*1000);k++;price.set(t/1000,+v[4])
  if(candle(closes,{s:'BTCUSDT',x:true,i:'1s',c:v[4],T:t+999,t},t+1000+kLag))sample(t+1000,t+1000+kLag,closes,false)
 }
 assert.equal(k,86400)
 let last=-1,pc=0
 await scan(unzip((fresh?dir+'fresh/':arc)+'BTCUSDT-trades-'+date+'.zip'),l=>{
  const v=l.split(','),ts=Math.floor(+v[4]/1000),at=ts+fastLag
  const r=win.push({s:'BTCUSDT',e:'trade',p:v[1],t:+v[0],T:ts},at)
  assert.ok(r)
  if(r.gap)stats.gaps++
  const cur=Math.floor(ts/1000)
  if(cur!==last&&last!==-1&&price.get(last)!==pc)stats.mismatch++
  last=cur;pc=r.c;stats.ticks++;sample(ts,at,r.closes,true)
 })
 assert.ok(last>=zero+86390&&stats.ticks>0)
 const rows=[],eligible=[]
 for(const [s,ev] of byStart){
  const m=dec?raw(s):parse(prefix+s+'.binz')
  assert.equal(s,m.start);assert.ok(s>=zero&&s<zero+86400)
  const other=marketDetails.get(s)
  if(other){stats.overlap++;if(other.winner!==m.winner){stats.disagree++;continue}}
  if(![0,1].includes(m.winner)||!Number.isInteger(m.settledMs)||m.settledMs<(s+300)*1000){stats.invalid++;continue}
  stats.markets++;eligible.push([s,m.winner,m.settledMs])
  const actual=m.reader(false),freeze=m.reader(true),prior=new Map()
  const t0=s*1000,rate=takerRate(s)
  if(oracle.has(t0)&&oracle.has(t0+300000)){
   stats.truth++
   if(+ (oracle.get(t0+300000).p<oracle.get(t0).p)!==m.winner)stats.other++
  }
  for(const {sec,at,leg,big,small,change,fast} of ev.sort((a,b)=>a.at-b.at)){
   const rel=at-t0
   function consider(model,kind,side,move,cap){
    const tag=model+':'+kind,h=prior.get(tag)??[]
    if(cap&&!allowed(kind,sec,h)||!cap&&(kind==='early'?h.length>=1:h.length>=2))return
    const a=actual(rel,side)
    if(!a?.length)return
    let order,estimate
    if(!cap){
     const pr=plan(kind,sec,h,a,rate,min)
     if(!pr.order)return
     order=pr.order;estimate=pr.instant.fill
    }else{
     if(a[0][0]>cap)return
     order=kind==='big'?{shares:50,maxPrice:.46}:{dollars:5,maxPrice:cap}
     if(model==='replicaGravia')estimate=kind==='big'?{qty:50,cost:23+50*rate*.46*.54}:probe(a,order,rate,min).fill
    }
    const r={start:s,sec,at,model,leg:kind,order,side,move,rate,min,initial:a.slice(0,20)}
    if(model.endsWith('Gravia')&&!gate(oracle,r,estimate))return
    h.push(sec);prior.set(tag,h)
    // Commit action and skips before looking at execution or winner.
    const options={}
    for(const [name,cfg] of Object.entries(configs))if(cfg[2]===model)options[name]=verdict(name,r,oracle)
    const p=freeze(rel+lag,side,rel),tr=cross(r,'control',p,freeze.ahead??0,at+lag)
    if(p){
     stats.proof++
     tr.observedAt=freeze.proof+t0
     tr.snapshotAt=freeze.snapshot+t0
     assert.ok(tr.snapshotAt>=tr.at&&tr.snapshotAt<=tr.observedAt&&tr.observedAt<=tr.at+500)
    }
    if(tr.resting){
     const seen=new Set(),token=side?'no':'yes'
     const prints=dec?m.prints:(sales[s]??[])
     const unknown=freeze.ahead==null
     tr.unknownQueue=unknown
     for(const [t,id,pr,q,direction] of prints){
      if(t<=tr.observedAt||t>=tr.until)continue
      const x=asSell({event_type:'last_trade_price',timestamp:t,asset_id:id,side:direction,price:pr,size:q},['yes','no'],side)
      if(!x||unknown&&x.price>=.46)continue
      onPrint('control',tr,x,token,seen)
     }
     tr.resting=false
    }
    assert.ok(!tr.fill||(p&&tr.fill.cost>0&&tr.fill.qty>0))
    stats.signals++
    rows.push({...r,original:ids[model],options,control:tr,offers:p?.slice(0,20),winner:m.winner,settledMs:m.settledMs})
   }
   if(leg)for(const model of fast?['v3Fast']:['v3','v3Gravia'])consider(model,leg,+(change<0),change)
   for(const model of fast?['replicaFast']:['replica','replicaGravia']){
    if(big)consider(model,'big',big.side,big.move,big.cap)
    if(small)consider(model,'small',small.side,small.move,small.cap)
   }
  }
 }
 console.log(JSON.stringify(stats))
 fs.writeFileSync(output+'day-'+d+'.json',JSON.stringify({stats,eligible,rows}))
}
if(import.meta.main)for(const day of process.argv.slice(2))await run(day)


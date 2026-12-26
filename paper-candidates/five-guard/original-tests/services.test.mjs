import test from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'

const root=resolve(process.env.PULSE_TEST_ROOT)
const start=1797991200,at=start*1000+200000
async function playback(service,start,at,url,mode){
 const {default:net}=await import('node:net')
 const {default:https}=await import('node:https')
 const {EventEmitter}=await import('node:events')
 const sessions=[],peers=[],timers=[]
 const bookId='0x'+'b'.repeat(64),tokens=['123','456']
 let now=at
 Date.now=()=>now
 globalThis.setInterval=(cb,ms)=>{timers.push([ms,cb]);return {unref(){}}}
 class Socket extends EventEmitter{
  constructor(path){super();this.path=path;this.readyState=1}
  setTimeout(){}setEncoding(){}write(){}send(){}end(){}close(){}destroy(){this.destroyed=true}
  frame(x){this.onmessage({data:JSON.stringify(x)})}
 }
 net.createConnection=path=>{const s=new Socket(path);peers.push(s);return s}
 https.get=()=>new Socket()
 globalThis.WebSocket=class extends Socket{constructor(path){super(path);sessions.push(this)}}
 const m={slug:'btc-updown-5m-'+start,conditionId:bookId,positionIds:tokens,acceptingOrders:true,
  closed:false,outcomes:'["Up","Down"]',description:'60-second',orderMinSize:5,orderPriceMinTickSize:.01,
  feeSchedule:{rate:.05,takerOnly:true,exponent:1}}
 globalThis.fetch=async input=>{
  const u=new URL(input)
  let data
  if(u.pathname.includes('klines')){
   const last=Number(u.searchParams.get('endTime'))+1
   data=Array.from({length:1000},(_,i)=>[last-(i+1)*1000,0,0,0,60000,0,last-i*1000-1])
  }else if(u.hostname.includes('gamma'))data={markets:[m]}
  else if(u.pathname.includes('clob-markets'))data={c:bookId,t:tokens.map((t,i)=>({t,o:i?'Down':'Up'})),mos:5,mts:.01,fd:{r:.05,e:1,to:true}}
  else data={condition_id:bookId,active:true,closed:false,accepting_orders:true}
  return {ok:true,status:200,headers:{get:()=>null},json:async()=>data}
 }
 await import(url)
 const wait=()=>new Promise(r=>setImmediate(r))
 await wait()
 const loop=timers.find(([ms])=>ms===(service==='pulse-ab'?50:200))[1]
 now+=10;loop();await wait()
 const ab=service==='pulse-ab'
 const send=x=>{
  if(ab)sessions.find(s=>s.path.includes('ws/market')).frame(x)
  else peers.find(s=>String(s.path).endsWith('.paired')).emit('data',JSON.stringify(x)+'\n')
 }
 const ask=ab?.64:.91,bid=ask-.01
 const snaps=tokens.map((asset_id,i)=>({market:bookId,asset_id,event_type:'book',tick_size:'.01',
  epoch:'E',seq:1,timestamp:String(now),bids:[{price:i?1-ask:bid,size:300}],asks:[{price:i?1-bid:ask,size:300}]}))
 send(snaps)
 sessions.find(s=>s.path.includes('@kline')).frame({k:{s:'BTCUSDT',i:'1s',x:true,t:at-1000,T:at-1,c:'60000'}})
 if(ab)sessions.find(s=>s.path.includes('@trade')).frame({s:'BTCUSDT',e:'trade',T:now,t:7,p:'60000'})
 now=at+30;loop();await wait()
 const delta=seq=>({market:bookId,event_type:'price_change',timestamp:String(now),price_changes:tokens.map((asset_id,i)=>({
  asset_id,side:i?'BUY':'SELL',epoch:'E',seq,price:i?1-ask:ask,size:240}))})
 now=at+150
 const prior=delta(2)
 if(mode==='late')now=at+215
 send(prior)
 if(mode==='step')send({event_type:'tick_size_change',market:bookId,asset_id:tokens[0],new_tick_size:'.1',timestamp:String(now)})
 now=at+(mode==='slow'?825:245);send(delta(3))
 now+=15;loop();await wait()
 process.emit('SIGTERM')
}
for(const service of ['pulse-ab','pulse-five'])for(const mode of ['ordinary','slow','late','step'])
test('B+C integration | '+service+' actual offline launch, '+mode+', shutdown and readback',t=>{
 const dir=mkdtempSync(join(tmpdir(),'pulse-offline-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 writeFileSync(join(dir,'start.json'),JSON.stringify({paper:true,version:1,start,after:0,deposit:4114,delay:175}))
 const rows=[start*1000,at].map((ms,i)=>JSON.stringify({event:'price',
  feed_id:'0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f',
  observed_at_ms:ms,price:i?60100:60000,vpsMs:ms}))
 writeFileSync(join(dir,'twap60.jsonl'),rows.join('\n')+'\n')
 const path=join(dir,'trace'),url=pathToFileURL(join(root,service,'live.mjs')).href
 const proc=spawnSync(process.execPath,['--input-type=module','-e',
  'await ('+playback.toString()+')(...'+JSON.stringify([service,start,at,url,mode])+')'],{cwd:dir,encoding:'utf8',timeout:20000,windowsHide:true,
  env:{...process.env,PAPER_ONLY:'1',STATE_DIRECTORY:dir,PULSE_KEEP_FIVE:'1',PULSE_RECORD_DIR:path}})
 assert.equal(proc.status,0,proc.stderr)
 const status=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'))
 const db=new DatabaseSync(join(dir,'paper.sqlite'),{readOnly:true})
 const ab=service==='pulse-ab'
 try{
  const records=db.prepare(ab?"SELECT body d FROM orders WHERE model='fav150'":"SELECT detail d,state,hold FROM trades WHERE model='late'").all()
  assert.equal(records.length,1,JSON.stringify(status.faults)+JSON.stringify(status.reasons))
  const order=JSON.parse(records[0].d)
  const hit=ab?order:order.tr.fill
  if(mode==='late'||mode==='step'){
   assert.equal(hit?.qty??0,0)
   const reason=ab?order.ended:order.tr.reason
   if(mode==='late'){
    assert.equal(reason,'late_book')
    assert.ok(ab?order.unknown&&order.uncertainReserve===order.reserve:records[0].state==='unknown'&&records[0].hold===order.reserve)
   }else assert.ok(['off_tick','off_tick_book'].includes(reason),reason)
  }else{
   assert.ok(hit.qty>0)
   assert.ok(Math.abs(hit.gross-(ab?25:20))<1e-6)
   assert.equal((ab?order:order.tr).confirmationLag,mode==='slow'?620:40)
  }
 }finally{db.close()}
 assert.equal(status.recording?.closed,true)
 assert.equal(status.recording.lossless,true)
 return import(pathToFileURL(join(root,'zerbit-competition/recorder.mjs'))).then(({verifyRecording})=>{
  const items=[]
  const result=verifyRecording(path,status.recording.runId,x=>items.push(x))
  assert.equal(result.lossless,true)
  const kinds=new Set(items.map(x=>x.kind))
  for(const k of ['candle','twap','market','book_frame','signal','submit','result','reject',...(ab?['@trade']:[])])assert.ok(kinds.has(k),k)
  assert.equal(items.filter(x=>x.kind==='book_frame').length,mode==='step'?4:3)
  assert.equal(items.filter(x=>x.kind==='result').length,1)
  assert.ok(items.every(x=>x.stream===service))
 })
})

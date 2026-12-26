import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT,'zerbit-competition')
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
test('B feeds | both lanes, parse failure, raw bytes and local/wire times survive readback',async t=>{
 const prev=globalThis.WebSocket
 globalThis.WebSocket=class{readyState=1;send(){}close(){}}
 t.after(()=>{globalThis.WebSocket=prev})
 const dir=mkdtempSync(join(tmpdir(),'raw-pulse-'))
 t.after(()=>{delete process.env.PULSE_RECORD_DIR;rmSync(dir,{recursive:true,force:true})})
 process.env.PULSE_RECORD_DIR=dir
 const {MarketFeeds}=await load('market-feeds')
 const rec=existsSync(join(root,'recorder.mjs'))?await load('recorder'):null
 const feeds=new MarketFeeds({limit:500,dual:true,printsOnly:true,transport:'js',fault(){},onPrint(){},onClose(){}})
 const time=Date.now(),m={condition:'BTC',tokens:['u','d'],tickSize:.01,start:Math.floor(time/300000)*300}
 const expected=[]
 try{
  for(const lane of feeds.lanes){
   feeds.connect(lane,m,time)
   const socket=lane.socket
   const frames=m.tokens.map((asset_id,i)=>({event_type:'book',market:m.condition,asset_id,tick_size:'.001',epoch:'E',seq:1,timestamp:String(time),
     bids:[{price:i?'.09':'.90',size:'45'}],asks:[{price:i?'.10':'.91',size:'45'}]}))
   frames.push({event_type:'price_change',market:m.condition,timestamp:String(time),price_changes:m.tokens.map((asset_id,i)=>({
    asset_id,price:i?'.09':'.91',size:String(36+lane.id),side:i?'BUY':'SELL',epoch:'E',seq:2}))})
   for(const x of frames){
    const raw=JSON.stringify(x)
    expected.push([lane.id,raw])
    socket.onmessage({data:lane.id?Buffer.from(raw):raw,received:time-2})
   }
   assert.equal(lane.book.cursors[0].seq,2)
   socket.onmessage({data:'{',received:time-2})
   expected.push([lane.id,'{'])
   assert.equal(lane.socket,null)
  }
 }finally{feeds.close();await rec?.closeRecorder()}
 assert.ok(rec,'no telemetry on accepted or malformed frames')
 const seen=[]
 const report=rec.verifyRecording(dir,rec.recordingStatus().runId,row=>seen.push(row))
 assert.equal(report.lossless,true)
 const frames=seen.filter(x=>x.kind==='book_frame')
 assert.deepEqual(frames.map(x=>[x.data.lane,x.data.raw]),expected)
 assert.ok(frames.every(x=>x.rx>=time&&x.data.wireRx===time-2&&x.data.start===m.start))
 assert.ok(seen.some(x=>x.kind==='tick'&&x.data.step===.001))
 assert.equal(seen.filter(x=>x.kind==='disconnect').length,2)
})

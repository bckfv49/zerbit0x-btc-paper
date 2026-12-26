import {trace} from './recorder.mjs'

// Each key is the right boundary of a completed BTCUSDT second. Legacy
// three-argument replay calls retain first-write-wins amongst themselves.
export class VersionedTape{
 candles=new Map()
 reports=new Map()
 newest=0
 lastReport=0
 version=0
 candleVersion=0
 #final=new Set()
 put(t,price,at,source='rest'){
  if(!(Number.isSafeInteger(t)&&t>0&&t%1000===0&&Number.isSafeInteger(at)&&t<=at&&Number.isFinite(price)&&price>0))return false
  if(source!=='rest'&&source!=='ws')return false
  // Only the first WS final may supersede a provisional REST close.
  if(this.candles.has(t)&&(source!=='ws'||this.#final.has(t)))return false
  if(source==='ws')this.#final.add(t)
  this.candles.set(t,price)
  this.newest=Math.max(t,this.newest)
  this.candleVersion++
  this.version++
  return true
 }
 oracle(t,p,at){
  if(!(Number.isSafeInteger(t)&&t>0&&t%1000===0&&Number.isFinite(p)&&p>0&&Number.isSafeInteger(at)&&at>=t))return false
  if(this.reports.has(t))return false
  this.reports.set(t,{p,at})
  this.lastReport=Math.max(t,this.lastReport)
  this.version++
  return true
 }
 resetOracle(){
  if(this.reports.size)this.version++
  this.reports.clear()
  this.lastReport=0
 }
 trim(at,reportAge=750000){
  const candles=this.candles.size,reports=this.reports.size
  for(const k of this.candles.keys())if(k<at-4500000){this.candles.delete(k);this.#final.delete(k)}
  for(const k of this.reports.keys())if(k<at-reportAge)this.reports.delete(k)
  if(candles!==this.candles.size)this.candleVersion++
  if(candles!==this.candles.size||reports!==this.reports.size)this.version++
 }
}

export function applyCandle(stream,tape,source,endMs,close,rx){
 const appliedMs=Date.now()
 const accepted=tape.put(endMs,close,rx,source)
 trace(stream,'candle',{source,endMs,close,appliedMs,accepted,version:tape.version},rx)
 return accepted
}

// vpsMs belongs to the upstream receiver. A local consumer can use the
// report only after the complete line has been read and applied here.
export function applyTwap(stream,tape,x,pollMs,readMs){
 const {observed_at_ms:observedMs,vpsMs}=x,price=Number(x.price),appliedMs=Date.now()
 if(!Number.isSafeInteger(observedMs)||!Number.isSafeInteger(vpsMs))return false
 const accepted=vpsMs>=observedMs&&tape.oracle(observedMs,price,Math.max(vpsMs,readMs,appliedMs))
 trace(stream,'twap',{observedMs,price,vpsMs,pollMs,readMs,appliedMs,accepted,version:tape.version},readMs)
 return accepted
}

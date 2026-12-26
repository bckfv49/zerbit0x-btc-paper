// Read-only diagnostics for the main BTC market. No changes to order clocks.
// All observations are in ms. A negative exchange leg is meaningful.
import {readFile, readdir, writeFile, rename} from 'node:fs/promises'
import {performance} from 'node:perf_hooks'

class Distribution {
  counts=new Map()
  max=null
  add(ms){
    // Bound the number of bins even during a clock discontinuity.
    const bin=Math.max(-60000,Math.min(60000,ms))
    this.counts.set(bin,(this.counts.get(bin)||0)+1)
    if(this.max===null||this.max<ms)this.max=ms
  }
  p90(n){
    let target=Math.ceil(n*.9)
    for(const k of [...this.counts.keys()].sort((a,b)=>a-b)){
      target-=this.counts.get(k)
      if(target<=0)return k
    }
    return null
  }
}
export class Interval {
  local=new Distribution()
  poly=new Distribution()
  future=0
  frames=0
  stall=0
  frame(rx,at,exchange,newest=exchange){
    // No invented zero when the native timestamp is absent (JS fallback).
    if(!Number.isSafeInteger(rx)||rx<=0||!Number.isSafeInteger(at)||at<rx||
       !Number.isSafeInteger(exchange)||exchange<=0)return
    this.frames++
    this.local.add(at-rx)
    this.poly.add(rx-exchange)
    if(newest>at)this.future++
  }
  row(end,span,host={}){
    const n=this.frames
    return [Math.floor(end/1000),this.local.p90(n),this.poly.p90(n),round(this.stall),
      host.cpu??null,host.load??null,host.steal??null,n?round(this.future*100/n):null,
      n,round(span/1000),this.local.max,this.poly.max,host.top??[]]
  }
}
const round=x=>Math.round(x*100)/100
const root='/sys/fs/cgroup/system.slice'
const read=async p=>{try{return await readFile(p,'utf8')}catch{return ''}}
async function list(path){try{return await readdir(path)}catch{return []}}
async function hostSample(){
  const time=performance.now()
  const [stat,avg,units]=await Promise.all([read('/proc/stat'),read('/proc/loadavg'),list(root)])
  const ticks=stat.split('\n',1)[0].trim().split(/\s+/).slice(1,9).map(Number)
  const services=[]
  // Include templated units in their systemd slices, never the slice total.
  const scan=(path,items)=>{
    for(const name of items)if(/^(?:pulse|zerbit)-[\w@.-]+\.service$/.test(name)&&name!=='pulse-dashboard.service')
      services.push([name.slice(0,-8),path+'/'+name+'/cpu.stat'])
  }
  scan(root,units)
  for(const name of units)if(/^system-(?:pulse|zerbit).*\.slice$/.test(name)){
    const path=root+'/'+name
    scan(path,await list(path))
  }
  const uses=new Map()
  for(let i=0;i<services.length;i+=5){
    await Promise.all(services.slice(i,i+5).map(async([name,path])=>{
      const v=/^usage_usec (\d+)$/m.exec(await read(path))
      if(v)uses.set(name,Number(v[1]))
    }))
  }
  return {time,ticks,uses,load:avg?Number(avg.split(' ')[0]):null}
}
export function hostDelta(a,b){
  const top=[]
  if(!a||!b||b.time<=a.time)return {}
  for(const [name,v] of b.uses){
    const diff=v-a.uses.get(name)
    if(diff>=0)top.push([name,diff/(10*(b.time-a.time))])
  }
  top.sort((x,y)=>y[1]-x[1])
  // /proc/stat guest times are already included in user/nice.
  const total=v=>v.reduce((x,y)=>x+y,0)
  const elapsed=total(b.ticks)-total(a.ticks),stolen=b.ticks[7]-a.ticks[7]
  return {cpu:top.length?round(top.reduce((s,t)=>s+t[1],0)):null,load:b.load,
    steal:elapsed>0&&stolen>=0&&stolen<=elapsed?round(100*stolen/elapsed):null,
    top:top.slice(0,3).map(([name,value])=>[name,round(value)])}
}
export function startLag(dir){
  const file=dir+'/lag-frames.json',recent=[]
  let data=new Interval(),previous,writing=false,begin=performance.now(),last=begin
  let losses=0
  hostSample().then(h=>{previous??=h}).catch(()=>{})
  // Keep the trading loop independent of diagnostic I/O. One write at most
  // may be in flight. A later successful snapshot includes earlier buckets.
  async function flush(sample,end,duration){
    writing=true
    try{
      const next=await hostSample().catch(()=>null)
      const row=sample.row(end,duration,hostDelta(previous,next))
      previous=next
      recent.push(row)
      if(recent.length>24)recent.shift()
      await writeFile(file+'.tmp',JSON.stringify({v:1,losses,rows:recent}),{mode:0o600})
      await rename(file+'.tmp',file)
    }catch{losses++}finally{writing=false}
  }
  const timer=setInterval(()=>{
    const t=performance.now()
    data.stall=Math.max(data.stall,t-last-20)
    last=t
    if(t-begin<10000)return
    const sample=data,span=t-begin
    begin=t;data=new Interval()
    if(writing){losses++;return}
    void flush(sample,Date.now(),span)
  },20)
  timer.unref()
  return (rx,at,exchange,newest)=>data.frame(rx,at,exchange,newest)
}

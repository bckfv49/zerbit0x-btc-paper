import fs from 'node:fs'
import {gzip} from 'node:zlib'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
const GiB=1024**3, rawLimit=2*GiB, floor=18*GiB
const tag=randomUUID().slice(0,8)
export class Journal {
 constructor(dir){
  this.dir=dir;this.raw=join(dir,'tape')
  fs.mkdirSync(this.raw,{recursive:true})
  this.stats={written:0,backpressure:0,diskSkips:0,free:0,stored:0,errors:0}
  this.part='';this.q=[];this.pending=false;this.active=null
  this.check()
 }
 check(){
  try{
   const v=fs.statfsSync(this.dir)
   this.stats.free=v.bavail*v.bsize
   const files=fs.readdirSync(this.raw).filter(f=>/^rx-\d{13}-[a-f0-9]{8}\.ndjson\.gz$/.test(f)).sort()
   const sizes=files.map(name=>fs.lstatSync(join(this.raw,name)).size)
   let n=sizes.reduce((a,b)=>a+b,0)
   // Rotation is confined to this service's disposable packet cache.
   for(let i=0;i<files.length&&n>rawLimit;i++){
    if(files[i]===this.active)continue
    fs.unlinkSync(join(this.raw,files[i]));n-=sizes[i]
   }
   this.stats.stored=n
  }catch{this.stats.errors++;this.stats.free=0}
 }
 message(row){
  if(this.stats.free<floor){this.stats.diskSkips++;return}
  if(this.q.length>36){this.stats.backpressure++;return}
  this.part+=JSON.stringify(row)+'\n'
  if(this.part.length>256*1024)this.flush()
 }
 flush(){
  if(!this.part)return
  const seg='rx-'+Math.floor(Date.now()/300000)*300000+'-'+tag+'.ndjson.gz'
  this.q.push([seg,this.part]);this.part='';this.next()
 }
 next(){
  if(this.pending||!this.q.length)return
  this.pending=true
  const [name,part]=this.q.shift()
  this.active=name
  gzip(part,{level:1},(err,buf)=>{
   const done=e=>{
    if(e)this.stats.errors++;else this.stats.written+=buf.length
    this.pending=false;this.active=null;this.next()
   }
   if(err)return done(err)
   fs.appendFile(join(this.raw,name),buf,done)
  })
 }
 json(file,event){
  const to=join(this.dir,file)
  fs.writeFileSync(to+'.tmp',JSON.stringify(event))
  fs.renameSync(to+'.tmp',to)
 }
 append(file,event){
  if(this.stats.free<16*GiB)return false
  fs.appendFileSync(join(this.dir,file+'.ndjson'),JSON.stringify(event)+'\n')
  return true
 }
}

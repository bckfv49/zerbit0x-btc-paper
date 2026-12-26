// A single writer owns an exclusive run directory. Each batch is a complete
// gzip member, even while the enclosing segment is still an unpublished .part.
import {parentPort,workerData} from 'node:worker_threads'
import {join} from 'node:path'
import {mkdirSync,statfsSync,openSync,closeSync,fsyncSync,writeFileSync,renameSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
const {dir,runId,minFreeBytes,segmentBytes,segmentMs,source}=workerData
const folder=join(dir,runId)
let fd,file,opened,size=0,segments=0,written=0,rawBytes=0,gzipBytes=0,finished=false
function freeSpace(required){
  const fs=statfsSync(dir)
  if(fs.bavail*fs.bsize<minFreeBytes+required)throw Object.assign(Error(),{code:'LOW_DISK'})
}
function publish(name){
  // Only rename over our own exclusive reservation in this private directory.
  // A crash between these calls leaves a .part and an invalid empty marker.
  closeSync(openSync(name,'wx',0o600))
  renameSync(name+'.part',name)
  if(process.platform!=='win32'){
    const d=openSync(folder,'r')
    try{fsyncSync(d)}finally{closeSync(d)}
  }
}
function seal(){
  if(fd===undefined)return
  closeSync(fd)
  fd=undefined
  publish(file)
  segments++
  size=0
}
function batch({body,bytes,count}){
  if(fd!==undefined && (size+bytes>segmentBytes || performance.now()-opened>=segmentMs))seal()
  const header=JSON.stringify({v:1,runId,source,segment:segments+1,count})+'\n'
  const compressed=gzipSync(header+body,{level:3})
  freeSpace(compressed.length+8192)
  if(fd===undefined){
    opened=performance.now()
    file=join(folder,String(segments+1).padStart(8,'0')+'.ndjson.gz')
    fd=openSync(file+'.part','wx',0o600)
  }
  writeFileSync(fd,compressed)
  fsyncSync(fd)
  size+=bytes
  written+=count
  rawBytes+=bytes
  gzipBytes+=compressed.length
  parentPort.postMessage({bytes,count,compressed:compressed.length,segments})
}
function finish({attempted,reasons}){
  seal()
  const dropped=Object.values(reasons).reduce((a,b)=>a+b,0)
  if(attempted!==written+dropped)throw Object.assign(Error(),{code:'BAD_COUNT'})
  const result={v:1,runId,source,attempted,written,dropped,reasons,segments,rawBytes,gzipBytes,lossless:dropped===0}
  const name=join(folder,'complete.json')
  freeSpace(8192)
  const out=openSync(name+'.part','wx',0o600)
  try{writeFileSync(out,JSON.stringify(result)+'\n');fsyncSync(out)}finally{closeSync(out)}
  publish(name)
  parentPort.postMessage({done:true,segments})
  finished=true
  parentPort.close()
}
function abort(e){
  finished=true
  if(fd!==undefined)try{closeSync(fd)}catch{}
  parentPort.postMessage({error:e.code||'WRITER_ERROR'})
  parentPort.close()
}
try{
  mkdirSync(dir,{recursive:true,mode:0o700})
  freeSpace(8192)
  mkdirSync(folder,{mode:0o700})
  parentPort.on('message',message=>{
    if(finished)return
    try{if(message.done)finish(message);else batch(message)}catch(e){abort(e)}
  })
}catch(e){abort(e)}

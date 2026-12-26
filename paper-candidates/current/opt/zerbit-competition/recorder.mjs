// Research telemetry only. Never delay or retry a trading decision for I/O.
// seq orders observations within one process, rx records the caller's original
// Unix millisecond timestamp. Multiple lanes can arrive out of timestamp order.
import {Worker} from 'node:worker_threads'
import {randomUUID} from 'node:crypto'
import {join,basename,dirname} from 'node:path'
import {readFileSync,readdirSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
const MiB=1024**2
const label=x=>typeof x==='string' && x.length>0 && x.length<=128
const valid=({stream,kind,data,rx})=>label(stream)&&label(kind)&&Number.isSafeInteger(rx)&&rx>=0&&data!==undefined
const count=values=>Object.values(values).reduce((a,b)=>a+b,0)
// Call sites must project public fields only. This catches accidental structured
// credentials. No raw authenticated frames, request URLs or headers are allowed.
const sensitive=/^(api[_-]?(key|secret)|authorization|cookie|headers?|pass(word|phrase)?|secret([_-]?key)?|private[_-]?key|access[_-]?token|signature)$/i
function publicField(key,value){
  if(sensitive.test(key))throw Error('private field')
  if(key==='data'&&(value===undefined||typeof value==='function'||typeof value==='symbol'))throw Error('missing data')
  return value
}
export function createRecorder({dir,minFreeBytes=4*1024*MiB,queueBytes=8*MiB,
                               segmentBytes=4*MiB,segmentMs=60000,flushMs=1000,warn=false,eager=true}={}){
  if(!dir){
    const status=()=>({enabled:false,closed:true,lossless:false})
    return {trace:()=>false,recordingStatus:status,closeRecorder:async()=>status()}
  }
  const runId=Date.now()+'-'+process.pid+'-'+randomUUID()
  const path=process.argv[1]||'node',service=basename(dirname(path))
  const source=(/^(pulse-(ab|five|traders)|zerbit-(paper|competition))$/.test(service)?service+'/':'')+basename(path)
  const batchBytes=Math.min(256*1024,segmentBytes)
  const reasons={invalid:0,queue:0,oversize:0,writer:0}
  let worker,timer,settle,error=null,closing=false,closed=false,rows=[],bytes=0
  let attempted=0,written=0,rawBytes=0,gzipBytes=0,segments=0,queuedBytes=0,peakBytes=0
  const completed=new Promise(resolve=>{settle=resolve})
  function recordingStatus(){
    return {enabled:true,runId,source,attempted,written,dropped:count(reasons),reasons:{...reasons},
      queuedBytes,peakBytes,rawBytes,gzipBytes,segments,closed,error,lossless:closed&&!error&&written===attempted}
  }
  function drop(reason){
    if(++reasons[reason]===1&&warn)console.warn('Pulse recording loss',runId,reason,error||'')
    return false
  }
  function fail(code){
    if(closed||error)return
    worker?.unref()
    error=code||'WORKER_ERROR'
    clearTimeout(timer)
    rows=[]
    queuedBytes=bytes=0
    reasons.writer=attempted-written-count(reasons)
    if(warn)console.warn('Pulse recording incomplete',runId,error)
    settle()
  }
  function post(message){
    if(error)return
    try{
      if(!worker){
        worker=new Worker(new URL('./recorder-worker.mjs',import.meta.url),{
          workerData:{dir,runId,source,minFreeBytes,segmentBytes,segmentMs},env:{},execArgv:[]})
        worker.on('error',e=>fail(e.code))
        worker.on('exit',()=>{if(!closed)fail('WORKER_EXIT')})
        worker.on('message',m=>{
          if(error)return
          if(m.error)return fail(m.error)
          segments=m.segments
            if(m.done){closed=true;worker.unref();settle();return}
          queuedBytes-=m.bytes
          written+=m.count
          rawBytes+=m.bytes
          gzipBytes+=m.compressed
        })
        worker.unref()
      }
      if(message)worker.postMessage(message)
    }catch(e){fail(e.code)}
  }
  function flush(){
    clearTimeout(timer)
    timer=undefined
    if(!rows.length||error)return
    post({bytes,count:rows.length,body:rows.join('')})
    rows=[]
    bytes=0
  }
  function trace(stream,kind,data,rx=Date.now()){
    if(closing)return false
    const seq=++attempted
    if(error)return drop('writer')
    if(!worker)post() // Reserve the run directory before the first timed flush.
    if(error)return false
    const row={seq,rx,stream,kind,data}
    if(!valid(row))return drop('invalid')
    let line
    try{line=JSON.stringify(row,publicField)+'\n'}catch{return drop('invalid')}
    const n=Buffer.byteLength(line)
    if(n>queueBytes)return drop('oversize')
    // Includes all batches awaiting the worker's fsync acknowledgement.
    if(n+queuedBytes>queueBytes)return drop('queue')
    if(n+bytes>batchBytes)flush()
    if(error)return false
    queuedBytes+=n
    peakBytes=Math.max(peakBytes,queuedBytes)
    rows.push(line)
    bytes+=n
    if(bytes>=batchBytes)flush()
    else timer??=setTimeout(flush,flushMs).unref()
    return !error
  }
  async function closeRecorder(){
    if(!closing){
      closing=true
      flush()
      post({done:true,attempted,reasons})
      if(!error)worker?.ref()
    }
    await completed
    closed=true
    return recordingStatus()
  }
  if(eager)post() // Start the thread outside the first market event.
  return {trace,recordingStatus,closeRecorder}
}

// Offline only. Visit is provisional until the final consistency checks pass.
// Missing completion, incomplete tail, CRC failure, mixed runs or bad ordering
// are fatal. Counted drops are readable but never marked lossless.
export function verifyRecording(dir,runId,visit=()=>{}){
  const check=ok=>{if(!ok)throw Error('incomplete or inconsistent Pulse recording')}
  check(typeof runId==='string'&&/^\d+-\d+-[a-f0-9-]{36}$/.test(runId))
  const folder=join(dir,runId)
  const end=JSON.parse(readFileSync(join(folder,'complete.json'),'utf8'))
  check(end.v===1&&end.runId===runId&&Number.isSafeInteger(end.segments)&&end.segments>=0)
  const files=readdirSync(folder)
  check(files.length===end.segments+1&&!files.some(name=>name.endsWith('.part')))
  let seq=0,seen=0,gaps=0,rawBytes=0,gzipBytes=0
  for(let i=1;i<=end.segments;i++){
    const compressed=readFileSync(join(folder,String(i).padStart(8,'0')+'.ndjson.gz'))
    gzipBytes+=compressed.length
    const lines=gunzipSync(compressed).toString('utf8').split('\n')
    check(lines.pop()===''&&lines.length>0)
    for(let n=0;n<lines.length;){
      const h=JSON.parse(lines[n++])
      check(h.v===1&&h.runId===runId&&h.source===end.source&&h.segment===i&&Number.isSafeInteger(h.count)&&h.count>0)
      for(let j=0;j<h.count;j++){
        const raw=lines[n++],row=JSON.parse(raw)
        rawBytes+=Buffer.byteLength(raw)+1
        check(valid(row)&&Number.isSafeInteger(row.seq)&&row.seq>seq)
        gaps+=row.seq-seq-1
        seq=row.seq
        seen++
        visit(row)
      }
    }
  }
  check(Number.isSafeInteger(end.attempted)&&end.attempted>=seq)
  gaps+=end.attempted-seq
  check(Object.values(end.reasons).every(x=>Number.isSafeInteger(x)&&x>=0))
  check(seen===end.written&&gaps===end.dropped&&gaps===count(end.reasons)&&end.lossless===(gaps===0))
  check(rawBytes===end.rawBytes&&gzipBytes===end.gzipBytes)
  return {...end,gaps}
}
export const recordingEnabled=!!process.env.PULSE_RECORD_DIR
export const {trace,recordingStatus,closeRecorder}=createRecorder({dir:process.env.PULSE_RECORD_DIR,warn:true})
if(recordingEnabled)process.once('beforeExit',closeRecorder)

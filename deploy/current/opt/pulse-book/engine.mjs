// The native module never owns wallets, routing, order ids or settlement.
// The built-in JS implementations remain runnable without a Rust toolchain.
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const file=fileURLToPath(new URL('./pulse_book.node',import.meta.url))
const required=process.env.PULSE_NATIVE==='required'
function load(){
  if(process.env.PULSE_NATIVE==='off'||(!required&&!existsSync(file)))return null
  try{
    const addon=createRequire(import.meta.url)(file)
    // Reject a wrong ABI at startup, before subscribing to a market.
    const book=new addon.Pair('m','u','d',500), result=new Float64Array(23)
    const frame='{"market":"m","event_type":"book","asset_id":"u","timestamp":"2","epoch":"e","seq":5,"bids":[{"price":"0.4","size":"50"}],"asks":[]}'
    if(book.apply(frame,3,result)!==6||result[11]!==2||result[13]!==.4||result[15]!==5||
       book.levels(0,true,false)[1]!==50||book.epoch(0)!=='e'||book.bidSize(0,.4)!==50||book.topBids(0,1)[0]!==.4||typeof book.sameDepth!=='function'||
       typeof addon.Trades!=='function'||typeof addon.sweepBatch!=='function')throw Error('ABI')
    return addon
  }catch(e){
    if(required)throw e
    console.warn('Pulse native unavailable, using reference implementation',e.code??e.message)
    return null
  }
}
export const native=load()
export const counters={engine:native?'rust':'js',byteBooks:0,byteTrades:0,deltas:0,snapshots:0,demotions:0,trades:0,batches:0}
function unpack(data){
  const pairs=new Array(data.length/2)
  for(let i=0;i<data.length;i+=2)pairs[i/2]=[data[i],data[i+1]]
  return pairs
}
// Book proxies retain only the last exported depth. Most updates need BBO only.
class Side {
  constructor(core,index){this.core=core;this.index=index}
  sync(out,i){
    if(this.version===out[i+5])return
    this.t=out[i];this.rx=out[i+1];this.bid=out[i+2];this.ask=out[i+3]
    this.version=out[i+5];this.buys=null;this.sells=null
  }
  get BUY(){return this.buys??=new Map(unpack(this.core.levels(this.index,true,false)))}
  get SELL(){return this.sells??=new Map(unpack(this.core.levels(this.index,false,false)))}
  copy(){return {t:this.t,rx:this.rx,bid:this.bid,ask:this.ask,BUY:this.BUY,SELL:this.SELL}}
}
export function upgradeBooks(Reference){
  if(!native)return Reference
  return class RustBooks extends Reference{
    #out
    constructor(meta,limit=500,legacyFloor){
      super(meta,limit)
      this.core=new native.Pair(meta.condition,meta.tokens[0],meta.tokens[1],limit,legacyFloor)
      this.#out=new Float64Array(23)
    }
    sync(flags){
      const o=this.#out
      this.last=o[0];this.staleSince=o[1]
      if(o[2]||this.blocked!=null)this.blocked=o[2]||null
      if(o[3]||this.need!=null)this.need=o[3]
      if(o[4])this.recovered=o[4]
      this.broken=o[5];this.changes=o[6];this.snapshots=o[7]
      this.skipped=o[8];this.duplicates=o[9];this.sequenced=o[10]
      for(let i=0;i<2;i++){
        const j=11+6*i
        if(!o[j])continue
        const side=this.books[i]??=new Side(this.core,i)
        side.sync(o,j)
        if(o[j+4]===-1)this.cursors[i]=null
        else if((flags&(4<<i))||!this.cursors[i])this.cursors[i]={epoch:this.core.epoch(i),seq:o[j+4]}
        else this.cursors[i].seq=o[j+4]
      }
    }
    // A nonzero result only represents a single matching book or delta.
    ingestThrough(raw,at,through){
      if(!this.core?.applyThrough||!Number.isSafeInteger(through))return 0
      return this.ingest(raw,at,through)
    }
    ingest(raw,at,through){
      if(!this.core||this.failed)return 0
      const bytes=typeof raw!=='string'
      if(raw[0] !== (bytes?123:'{'))return 0
      let code
      try{
        if(bytes&&this.core.applyBytes){
          code=this.core.applyBytes(raw,at,this.#out,through??Infinity)
        }else{
          const text=bytes?raw.toString('utf8'):raw
          code=through===undefined?this.core.apply(text,at,this.#out):this.core.applyThrough(text,at,this.#out,through)
        }
        if(!code)return 0
        this.sync(code)
      }catch(error){
        // No replay of a partially applied frame and no handoff to a stale book.
        this.failed=true;this.blocked=at;this.broken++
        this.books=[null,null];this.cursors=[null,null];this.core=null
        const o=this.#out
        this.skipped=o[8];this.changes=o[6];this.sequenced=o[10];this.duplicates=o[9]
        throw error
      }
      if(bytes&&this.core.applyBytes)counters.byteBooks++
      if(code&1)counters.deltas++;else counters.snapshots++
      return code&3
    }
    read(x,at){
      if(x.market!==this.meta.condition||!['price_change','book'].includes(x.event_type))return
      if(this.core){
        if(this.ingest(JSON.stringify(x),at))return
        // Unknown wire format. Transfer *both* books before applying this event.
        this.books=this.books.map(b=>b?.copy()??null)
        this.core=null;counters.demotions++
      }
      return super.read(x,at)
    }
    topBids(i,count){
      return this.core?unpack(this.core.topBids(i,count)):[...this.books[i].BUY].sort((a,b)=>b[0]-a[0]).slice(0,count)
    }
    levels(i,t,oneSided=false){
      if(!this.core)return super.levels(i,t,oneSided)
      if(!(oneSided?this.synced(t):this.ready(t)))return null
      if(this.books[i].ask===1||this.books[1-i].bid===0)return null
      // Independent, sorted, frozen at call time. No reference into mutable depth.
      const raw=this.core.levels(i,false,true)
      return unpack(raw)
    }
  }
}

export function newTradeReader(Reference,reuse=false){
  if(!native){
    const engine=new Reference()
    return (raw,at)=>engine.push(JSON.parse(raw),at)
  }
  const engine=new native.Trades(),out=new Float64Array(12)
  // The synchronous decision consumes scalars immediately. Callers retaining
  // a result across ticks must keep the default (independent snapshots).
  const slots=Array.from({length:4},()=>({t:0,c:0,id:0}))
  const view={t:0,c:0,id:0,gap:false,closes:Array(7)}
  const tick=i=>{
    const v=reuse?slots[i/3]:{}
    v.t=out[i];v.c=out[i+1];v.id=out[i+2]
    return v
  }
  return (raw,at)=>{
    let flags=typeof raw==='string'?engine.push(raw,at,out):
      engine.pushBytes?engine.pushBytes(raw,at,out):engine.push(raw.toString('utf8'),at,out)
    if(!flags){
      const x=JSON.parse(raw)
      if(x.e!=='trade'||x.s!=='BTCUSDT'||!Number.isSafeInteger(x.t)||!Number.isSafeInteger(x.T))return null
      flags=engine.decoded(x.T,x.t,Number(x.p),at,out)
    }
    if(!(flags&2))return null
    const result=reuse?view:{closes:Array(7)}
    const closes=result.closes
    if(reuse&&flags&4){closes.length=0;closes.length=7}
    closes[6]=tick(0)
    if(flags&8)closes[5]=tick(3)
    if(flags&16)closes[3]=tick(6)
    if(flags&32)closes[0]=tick(9)
    if(typeof raw!=='string'&&engine.pushBytes)counters.byteTrades++
    counters.trades++
    result.t=out[0];result.c=out[1];result.id=out[2];result.gap=!!(flags&4)
    return result
  }
}

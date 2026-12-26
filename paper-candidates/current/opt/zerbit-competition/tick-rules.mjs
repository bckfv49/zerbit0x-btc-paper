// Price grid for a single market, shared across redundant lanes. The caller
// passes a book only after its sequence and contents were accepted by Books.
const allowed=new Set([.1,.01,.005,.0025,.001,.0001])
export const isTick=step=>allowed.has(step)
export function applyTick(meta,x,now,gate,{primary=true}={}){
  if(!x||x.market!==meta.condition||!meta.tokens.includes(x.asset_id))return false
  const book=x.event_type==='book'
  if(book?x.tick_size==null:x.event_type!=='tick_size_change')return false
  const at=x.timestamp==null?null:Number(x.timestamp)
  if(at==null){
    if(book||!primary||meta.tickAt)return false
  }else if(!Number.isSafeInteger(at)||at<=0||at>now+100||at<(meta.tickAt??0))return false
  const step=Number(book?x.tick_size:x.new_tick_size)
  if(!isTick(step))throw Error('tick')
  // During a tie the explicit transition wins over the previous snapshot.
  if(book&&at===meta.tickAt&&meta.tickExplicit)return false
  if(at!=null){meta.tickAt=at;meta.tickExplicit=!book}
  meta.tickVersion=(meta.tickVersion??0)+1
  if(step===meta.tickSize)return false
  meta.gridRx=now
  meta.tickSize=step
  if(gate)gate.nextAudit=0
  return true
}

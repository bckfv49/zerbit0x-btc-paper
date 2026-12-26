// Only an official outcome can release a position. A price alone is never a payout.
const pair=x=>Array.isArray(x)&&x.length===2
const list=x=>typeof x==='string'?JSON.parse(x):x
const price=(v,p)=>v===p||v===String(p)
function binary(prices){
 if(!pair(prices))return null
 for(const i of [0,1])if(price(prices[i],1)&&price(prices[1-i],0))return i
 return null
}
export function confirmed(m,r,source){
 if(!r||r.closed!==true||!pair(m.tokens)||m.tokens[0]===m.tokens[1])return null
 if(source==='clob'){
  if(r.condition_id!==m.condition||r.market_slug!==m.slug||r.accepting_orders!==false||!pair(r.tokens))return null
  const sides=m.tokens.map((token,i)=>r.tokens.find(t=>t?.token_id===token&&t.outcome===(i?'Down':'Up')))
  if(sides.some(t=>!t))return null
  const i=binary(sides.map(t=>t.price))
  return i!==null&&sides[i].winner===true&&sides[1-i].winner===false?i:null
 }
 if(source!=='gamma'||r.slug!==m.slug||r.conditionId!==m.condition||r.acceptingOrders!==false||
    Date.parse(r.endDate)!==m.end*1000||![r.umaResolutionStatus,r.resolutionStatus].includes('resolved'))return null
 try{
  const tokens=list(r.positionIds??r.clobTokenIds),names=list(r.outcomes)
  if(!pair(tokens)||!pair(names)||names[0]!=='Up'||names[1]!=='Down'||m.tokens.some((v,i)=>tokens[i]!==v))return null
  return binary(list(r.outcomePrices))
 }catch{return null}
}
export async function recover(m,request=fetch){
 for(const [source,url]of [
  ['clob','https://clob.polymarket.com/markets/'+encodeURIComponent(m.condition)],
  ['gamma','https://gamma-api.polymarket.com/markets/slug/'+encodeURIComponent(m.slug)]
 ]){
  try{
   const r=await request(url,{signal:AbortSignal.timeout(3500),redirect:'error',cache:'no-store'})
   if(!r.ok||!(Number(r.headers.get('age'))<=2))continue
   const side=confirmed(m,await r.json(),source)
   if(side!==null)return {side,source}
  }catch{ /* Network and malformed responses stay pending. */ }
 }
 return null
}

// Called both on the market event and on the regular clock. Async responses
// never write the ledger. Rotation, rechecks and WS races have one writer.
export function settleDue(t,{channels,ledger,tape,fault,count,lookup=recover,clock=Date.now}){
 // Reconcile from the durable orders, including the market current at boot.
 // Recovery-only entries do not connect to a live book or create trading signals.
 if(ledger.halted)return
 const due=new Map()
 for(const o of ledger.open){
  if(t<(o.market+300)*1000)continue
  if(!due.has(o.market))due.set(o.market,[])
  due.get(o.market).push(o)
 }
 for(const [k,rows] of due){
  if(!rows.some(o=>o.qty)&&!channels.has(k))continue
  let c=channels.get(k)
  if(!c||c.closed){
   c={start:k,end:(k+300)*1000,restOnly:true,run(){},clear(){},disconnect(){}}
   channels.set(k,c)
  }
  if(rows.some(o=>o.unknown)){
   if(!c.unknownReported)fault('order_unknown')
   c.unknownReported=true
   if(!rows.some(o=>o.qty>0)){
    c.disconnect('rotation');channels.delete(k)
    continue
   }
  }
  const first=rows[0]
  const ref=c.m??first
  if(c.end!==(k+300)*1000||(c.m&&(ref.start!==k||ref.end!==k+300||ref.slug!=='btc-updown-5m-'+k))||
     !ref.condition||!pair(ref.tokens)||ref.tokens[0]===ref.tokens[1]||
     rows.some(o=>o.condition!==ref.condition||!pair(o.tokens)||o.tokens.some((v,i)=>v!==ref.tokens[i]))){
   if(!c.identityConflict)fault('position_identity')
   c.identityConflict=true
   continue
  }
  if(!c.m){
   c.m={condition:first.condition,start:k,end:k+300,slug:'btc-updown-5m-'+k,tokens:first.tokens}
   c.restOnly=true
  }
 }
 for(const [k,c] of channels){
  if(c.closed||c.identityConflict||t<c.end)continue
  const close=()=>{c.closed=true;c.disconnect('rotation');channels.delete(k)}
  if(!ledger.open.some(o=>o.market===k&&o.qty>0)){
   c.clear('expired',t)
   ledger.empty(k);close();continue
  }
  const x=tape.reports.get(k*1000),y=tape.reports.get(c.end)
  // Keep the cross-check even if the market outlives the oracle ring buffer.
  if(x&&y&&x.at<=t&&y.at<=t)c.checkSide=y.p>=x.p?0:1
  if(c.winner){
   const {ms,side,source='ws'}=c.winner
   if(c.checkSide!==undefined&&c.checkSide!==side){
    if(!c.conflict){fault('conflict');c.conflict=true}
    c.winner=null
   }else{
    const both=c.checkSide!==undefined
    ledger.settle(c.m,side,ms,source+(both?'+twap':''))
    close();count(source==='ws'&&both?'both':source)
    continue
   }
  }
  if(t>=c.end+180000&&!c.restOnly){
   c.restOnly=true;c.disconnect('rotation');fault('unconfirmed')
  }
  if(!c.m||t<c.end+45000||c.polling||t<(c.retryAt||0))continue
  c.polling=true
  void lookup(c.m).then(result=>{
   if(result&&!c.closed&&!c.winner&&channels.get(k)===c&&[0,1].includes(result.side))
    c.winner={...result,ms:clock()}
   else if(!result&&!c.closed)fault('payout_pending')
  }).catch(()=>fault('payout')).finally(()=>{
   c.retryAt=clock()+15000;c.polling=false
  })
 }
}

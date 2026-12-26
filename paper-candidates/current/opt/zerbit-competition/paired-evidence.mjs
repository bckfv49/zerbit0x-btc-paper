// The last acknowledgement can be contradicted by a later relay frame.
// Claims are scoped to one market, token, epoch and sequence. Nothing in
// this module authorizes a fill, a release or a change to an old ledger.
export function claimsFor(meta,items,at){
 const claims=[]
 for(const x of items){
  if(x?.market!==meta.condition)continue
  const snapshot=x.event_type==='book'
  const rows=snapshot?[x]:x.event_type==='price_change'?x.price_changes:null
  if(!Array.isArray(rows))continue
  for(const v of rows){
   const i=meta.tokens.indexOf(v?.asset_id)
   if(i<0||typeof v.epoch!=='string'||!v.epoch||!Number.isSafeInteger(v.seq)||v.seq<0)continue
   if(snapshot){
    const levels=a=>Array.isArray(a)&&a.length<=2048?a.map(r=>[+r?.price,+r?.size]):null
    claims.push([v.epoch,v.seq,i,+x.timestamp,'book',levels(x.bids),levels(x.asks)])
   }else claims.push([v.epoch,v.seq,i,+x.timestamp,v.side,+v.price,+v.size])
  }
 }
 return {market:meta.condition,start:meta.start,at,claims}
}

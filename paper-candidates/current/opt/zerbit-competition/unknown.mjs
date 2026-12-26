// Status only. No wall clock reads from the trading path. Never backdate a
// legacy transition to submission time or reset the age on every restart.
export function unknownByReason(rows,now){
 const groups=new Map()
 const age=ms=>Number.isSafeInteger(ms)&&ms>0&&ms<=now?now-ms:null
 for(const {reason,at,since,held,sellShares=0} of rows){
  const key=reason||'legacy'
  if(!groups.has(key))groups.set(key,{count:0,held:0,sellShares:0,
    oldestAgeMs:null,youngestAgeMs:null,oldestOrderAgeMs:null,undated:0})
  const g=groups.get(key)
  g.count++
  g.held+=held
  g.sellShares+=sellShares
  const placement=age(at),elapsed=since>=at?age(since):null
  if(placement!=null)g.oldestOrderAgeMs=Math.max(g.oldestOrderAgeMs??0,placement)
  if(elapsed==null)g.undated++
  else{
   g.oldestAgeMs=Math.max(g.oldestAgeMs??0,elapsed)
   g.youngestAgeMs=Math.min(g.youngestAgeMs??Infinity,elapsed)
  }
 }
 for(const g of groups.values()){
  g.held=Math.round(g.held*1e8)/1e8
  g.sellShares=Math.round(g.sellShares*1e8)/1e8
 }
 return Object.fromEntries(groups)
}

// Reporting only. A pending sale can block settlement without tying up cash.
export function unknownStatus(rows,now,balance){
 const groups=unknownByReason(rows,now)
 let cash=0,sellShares=0
 const items=Object.values(groups)
 for(const g of items){cash+=g.held;sellShares+=g.sellShares}
 cash=Math.round(cash*1e8)/1e8
 sellShares=Math.round(sellShares*1e8)/1e8
 const pct=Number.isFinite(balance)&&balance>0?100*cash/balance:null
 return {unknownByReason:groups,unknownExposure:{cash,pct,sellShares,alert:items.length>0}}
}

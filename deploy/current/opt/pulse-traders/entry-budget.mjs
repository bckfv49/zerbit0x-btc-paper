// Paper only. Preserve mixed-version/long-duration markets that began
// before rollout. Do not touch pre-existing orders, fills or settlement.
const oneCycle=new Set(['grid','mo','egh','tms','bone','gridT','turn','rat'])
export const effective=1797865200 // 21 December 2026 18:00 MSK
export function exposurePlan(id,m,p,choices){
 if(!oneCycle.has(id)||m.start<effective||!choices.length)return choices
 if(!p.spent){
  // The original ladder could spend 3 independent clips on the same side.
  // Limit initial quotes to one clip on each side. The two sides of an
  // opening maker pair must leave at least one cent to cover imbalance.
  const offered=new Map()
  for(const o of choices)if(!o.sell&&!offered.has(o.side))offered.set(o.side,o)
  if(offered.size===2&&offered.get(0).px+offered.get(1).px>.99+1e-8)return []
  return [...offered.values()]
 }
 // No pyramiding, and no new round-trip after sale or merge. Preserve exits.
 const sales=choices.filter(o=>o.sell&&p.qty[o.side]>=o.qty-1e-8)
 if(sales.length)return sales
 const i=p.qty[0]>p.qty[1]?1:0
 const deficit=Math.floor((p.qty[1-i]-p.qty[i]+1e-8)*100)/100
 if(!(deficit>=m.min))return []
 const avg=p.basis[1-i]/p.qty[1-i]
 for(const o of choices){
  if(o.sell||o.side!==i)continue
  const qty=Math.min(deficit,o.qty)
  const fees=o.passive?0:o.px*(1-o.px)*m.rate+.0001/qty
  if(qty>=m.min&&avg+o.px+fees<=.99+1e-8)return [{...o,qty}]
 }
 return []
}
// An already-owned, unpaired share can be hedged even when gross cash
// reserved for other positions has reached the risk budget. Cash and
// market-size checks still apply. Never give credit for unfilled inventory.
export function reducing(id,p,o,reserve){
 if(!oneCycle.has(id))return false
 const j=1-o.side
 return !o.sell&&p.orders.length===0&&p.qty[j]>0&&o.qty<=p.qty[j]-p.qty[o.side]+1e-8&&
   reserve+o.qty*p.basis[j]/p.qty[j]<=.99*o.qty+1e-8
}

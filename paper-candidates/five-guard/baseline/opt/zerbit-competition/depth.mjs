// Assumption for paper takers, not a measured queue probability. Each
// independent model gets its own book. Diagnostic scenarios stay explicit.
export const DEPTH_SHARE=.5
export const executionVersion='audit-23-depth-v2'
const norm=x=>Math.round(x*1e8)/1e8

// A newer sequence, omission from a partial snapshot or a better price
// isn't evidence that shares at an unchanged level have been replenished.
// Store only touched levels. The serialized state travels with each fill.
export function budget(raw,previous={},sell=false){
 const state={...previous},levels=[],sizes=new Map()
 const key=p=>String(norm(sell?1-p:p))
 for(const [p,n] of raw??[]){
  if(!(p>0&&p<1&&Number.isFinite(n)&&n>=0)||sizes.has(key(p)))throw Error('invalid execution depth')
  const k=key(p)
  sizes.set(k,n)
  // Size changes alone do not prove replenishment. Keep the cumulative debit.
  const available=Math.max(0,n*DEPTH_SHARE-(state[k]?.[1]??0))
  if(available>1e-8)levels.push([p,available])
 }
 function use(q){
  if(!(q>=0&&Number.isFinite(q)))throw Error('invalid fill')
  for(const [p,n] of levels){
   if(q<1e-8)break
   const k=key(p),used=Math.min(q,n)
   state[k]=[sizes.get(k),norm((state[k]?.[1]??0)+used)]
   q-=used
  }
  if(q>1e-6)throw Error('depth overrun')
  return state
 }
 return {levels,use}
}
// Per model, market and direction. Keep this part on the row, not in a
// separate global cache that would be lost on restart or leak across models.
function viewFor(row,history,levels){
 const market=row.market??row.start
 const prior=history.findLast(r=>r!==row&&(r.market??r.start)===market&&
   r.model===row.model&&r.side===row.side&&r.ownDepth)
 return budget(levels,prior?.ownDepth)
}
// Admission is read-only. Recompute at the target, never freeze the entry sizes.
export function preview(row,history,levels){
 return viewFor(row,history,levels).levels
}
export function execute(row,history,levels,fn){
 const view=viewFor(row,history,levels)
 const result=view.levels.length?fn(view.levels):{reason:'depth_consumed'}
 row.ownDepth=view.use(result?.fill?.qty??0)
 row.executionVersion=executionVersion
 return result
}

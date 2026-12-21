// Financial history stays in SQLite. Fold complete, settled windows chronologically
// into totals. Open windows (including partial fills) keep their full event data.
import {cash} from './paired-core.mjs'
function fresh(){
  return {fills:0,wins:0,settled:0,spend:0,fees:0,open:0,available:cash,
    realized:0,dd:0,attempts:0,partial:0,peak:cash}
}
function include(total,r,tr){
  total.attempts++
  const f=tr?.fill
  if(!f)return
  total.fills++;total.fees+=f.fee;total.spend+=f.cost
  if(r.order&&(r.order.shares?f.qty<r.order.shares-1e-5:f.gross<r.order.dollars-1e-5))total.partial++
  if(!r.payouts){total.open+=f.cost;return}
  const pnl=f.qty*r.payouts[r.side]/1e6-f.cost
  if(pnl>0)total.wins++
  total.net=(total.net??0)+pnl
}
function finish(t){
  if(t.net==null)return
  t.settled++
  t.available+=t.net
  delete t.net
  t.peak=Math.max(t.peak,t.available)
  t.dd=Math.max(t.dd,t.peak-t.available)
  t.realized=t.available-cash
}
export class Settled {
  constructor(visit){
    this.visit=visit
    this.totals={}
    this.count=0;this.extra=0
  }
  fold(group){
    const changed=new Set()
    const add=(id,r,tr)=>{
      const total=this.totals[id]??=fresh()
      include(total,r,tr)
      changed.add(total)
    }
    for(const r of group){
      this.visit(r,add);this.count++
      if(r.model==='extra')this.extra++
    }
    for(const t of changed)finish(t)
  }
  // SQL ordering is by settlement time, with an explicit stable order for ties.
  load(db,observe=()=>{}){
    const rows=[],group=[]
    const query=db.prepare(`SELECT id,data FROM samples ORDER BY
      json_extract(data,'$.settledMs'),json_extract(data,'$.start'),json_extract(data,'$.at')`)
    for(const {id,data} of query.iterate()){
      const r=JSON.parse(data)
      observe(r,id)
      if(!r.payouts){rows.push(r);continue}
      if(group.length&&group[0].start!==r.start){this.fold(group);group.length=0}
      group.push(r)
    }
    if(group.length)this.fold(group)
    return rows.sort((a,b)=>a.at-b.at)
  }
  compact(rows){
    let kept=0
    const groups=new Map()
    for(const r of rows){
      if(!r.payouts){rows[kept++]=r;continue}
      if(!groups.has(r.start))groups.set(r.start,[])
      groups.get(r.start).push(r)
    }
    for(const g of [...groups.values()].sort((a,b)=>a[0].settledMs-b[0].settledMs))this.fold(g)
    rows.length=kept
  }
  snapshot(rows){
    const out={}
    for(const [key,total] of Object.entries(this.totals))out[key]={...total}
    const add=(id,r,tr)=>include(out[id]??=fresh(),r,tr)
    for(const r of rows)this.visit(r,add)
    return key=>{
      const {peak,...result}=out[key]??fresh()
      result.available-=result.open
      return result
    }
  }
}
export function archiveAccount(){
  return new Settled((r,add)=>add('trade',r,r.trade))
}
// Only revision pointers are indexed, in a temporary SQLite table. Historical
// rows can always be replayed, even if a follower was down at settlement.
export function makeReplay(db){
  db.exec('CREATE TEMP TABLE feed_revisions(rev INTEGER PRIMARY KEY, model TEXT, sid TEXT UNIQUE)')
  const index=db.prepare('INSERT OR REPLACE INTO feed_revisions VALUES(?,?,?)')
  const pages=db.prepare(`SELECT s.data FROM feed_revisions r JOIN samples s ON s.id=r.sid
    WHERE r.rev>? AND r.rev<=? AND r.model IN (?,?) ORDER BY r.rev LIMIT 101`)
  return {
    note(r,id){if(r.commonId)index.run(r.rev,r.solo&&r.model==='replica'?'replicaSolo':r.model,id)},
    page(model,after,revision){
      const late=model==='late'
      return pages.all(after,revision,late?'replica':model,late?'extra':model==='replica'?'replicaSolo':model).map(x=>JSON.parse(x.data))
    }
  }
}

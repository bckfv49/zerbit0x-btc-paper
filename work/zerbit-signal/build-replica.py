from pathlib import Path
def read(n):return Path(n).read_text(encoding="utf-8-sig")
def out(n,v):Path(n).write_text(v,encoding="utf-8")
out('replica-feed.mjs',read('paired-feed.mjs').replace('length>4','length>7').replace('length===4','length===7'))
out('zerbit-replica.service',read('zerbit-latency-v3.service').replace('zerbit-latency-v3','zerbit-replica').replace('shadow-live','replica-live').replace('latency and risk trial','zerbit historical replica'))
s=read('shadow-live.mjs').replace('paired-feed','replica-feed').replace("import {lags,legs,plan,select,summarize} from './shadow-rules.mjs';","import {signal,take,passive} from './replica-rules.mjs';").replace('version:3','version:4').replace('version!==3','version!==4')
def cut(a,b,value):
 global s
 s=s[:s.index(a)]+value+s[s.index(b,s.index(a)):]
cut('const write=r=>','let spot,market',"""const write=r=>put.run([r.start,r.sec,r.leg].join(':'),JSON.stringify(r));
const save=()=>metaPut.run(JSON.stringify(state));
const rows=db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data)).sort((a,b)=>a.at-b.at);
for(const r of rows){
 if(!r.trade||r.trade.resting){
   r.trade??={reason:'restart'};r.trade.resting=false;r.trade.interrupted=true;write(r);
 }
}
save();
let resting=null,seen=new Set(),dirty=true,summary;
""")
cut('function mark(','function disconnectSpot',"""function closeRest(reason){
 if(!resting)return;
 resting.trade.resting=false;resting.trade.endReason=reason;
 write(resting);resting=null;seen.clear();
}
function print(x,at){
 if(!resting||x.event_type!=='last_trade_price'||x.market!==resting.condition||+x.timestamp>at||at>resting.trade.until+1000)return;
 if(passive(resting.trade,x,meta.tokens[resting.side],seen)){
   write(resting);dirty=true;
   if(resting.trade.fill.qty>=50)closeRest('full');
 }
}
function decide({t},at,started){
 const start=windowAt(at),sec=t/1000-start;
 if(at>=state.ends||meta?.start!==start)return;
 for(const leg of ['big','small']){
  const prior=rows.filter(r=>r.start===start&&r.leg===leg).map(r=>r.sec);
  const a=signal(leg,sec,closes,prior);
  if(!a)continue;
  const {side,move,cap}=a,{rate,min,condition}=meta;
  const levels=book?.levels(side,at);
  if(!levels){inc(state.skips,'book');continue}
  if(levels[0][0]>cap){inc(state.skips,'price');continue}
  const big=leg==='big',order=big?{shares:50,maxPrice:cap}:{dollars:5,maxPrice:cap};
  const reserve=rows.reduce((v,r)=>v+(!r.trade?r.reserve:r.trade.resting?(50-(r.trade.fill?.qty??0))*.46:0),0);
  const row={start,sec,at,leg,side,condition,move,order,rate,spotLag:at-t,ask:levels[0][0],reserve:(big?23:5)*(1+rate)+.00001};
  if(stats(rows,'trade').available-reserve<row.reserve){inc(state.skips,'cash');continue}
  rows.push(row);write(row);
  function execute(){
   const stamp=now(),ms=Math.floor(performance.now()-started);
   if(ms<175)return setTimeout(execute,175-ms);
   const later=meta?.condition===condition?book?.levels(side,stamp):null;
   const tr=row.trade={at:stamp,ms,age:book?.age(stamp)};
   if(ms>200||!later)tr.reason=ms>200?'timer_late':'no_book';
   else if(!big)Object.assign(tr,probe(later,order,rate,min));
   else{
     tr.fill=take(later,rate);tr.takerQty=tr.fill?.qty??0;
     if(tr.takerQty<50){resting=row;tr.resting=true;tr.until=stamp+3000}
   }
   write(row);dirty=true;
  }
  setTimeout(execute,Math.max(0,at+175-now()));
 }
}
""")
s=s.replace('const old=market;', "closeRest('disconnect');const old=market;").replace('[data])book.read(x,at);','[data]){book.read(x,at);print(x,at)}')
cut('          for(const k of lags)','        }\n        db.exec', '')
cut('    summary=summarize','    dirty=false;',"""    summary=stats(rows,'trade');
""")
s=s.replace('  if(t>resolution', "  if(resting&&t>resting.trade.until+1000)closeRest('timeout');\n  if(t>resolution")
out('replica-live.mjs',s)

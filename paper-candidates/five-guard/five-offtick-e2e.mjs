// Run: node five-offtick-e2e.mjs /absolute/path/to/Pulse-P0-reserve/candidate/opt
// Real decide(), connect(), disconnect() from pulse-five/live.mjs; real Books, Releases, rules, depth, file SQLite.
// Isolated only: clock, socket, market metadata, oracle frame.
import {readFileSync,mkdtempSync} from 'node:fs'
const root=process.argv[2], load=p=>import(root+'/'+p+'.mjs')
const {Ledger}=await load('pulse-five/ledger'), R=await load('pulse-five/rules')
const {Releases}=await load('pulse-five/base/release'), {Books,failure}=await load('pulse-five/base/nex-book')
const {MarketGate}=await load('pulse-five/base/market-gate'), {probe,maxAge}=await load('pulse-five/base/paired-core')
const depth=await load('zerbit-competition/depth'), {applyTick}=await load('zerbit-competition/tick-rules')
const {gridReason}=await load('zerbit-competition/execution-clock')
const src=readFileSync(root+'/pulse-five/live.mjs','utf8')
const cut=w=>src.slice(src.indexOf(w)).match(/^[\s\S]*?^}/m)[0]
const start=1797991200, t0=(start+200)*1000, cond='0x'+'b'.repeat(64), tok=['u','d']
function run(name,{bookLevel=null,proof='snapshot',p=.9957}={}){
 const file=mkdtempSync('/tmp/f-')+'/paper.sqlite', cfg={paper:true,version:1,start,after:0}
 let now=t0, sock
 const ledger=new Ledger(file,cfg), rel=new Releases({blocked:()=>null},{wait:5000,clock:true})
 const ctx={ledger,rel,Books,failure,applyTick,gridReason,probe,maxAge,decision:R.decision,delay:R.delay,
  preview:depth.preview,executeDepth:depth.execute,recordingEnabled:false,trace(){},inc(){},fault(){},tape:{version:0},
  Date:{now:()=>now},gate:{blocked:()=>null},follow:()=>sock={send(){},close(){},source:'x'}}
 const api=Function(...Object.keys(ctx),`let meta,book,sock,next=0,ping=0,opened=0,nowMarket=${start},frame
  const holds={},reasons={},visits={},usage={}
  ${cut('function disconnect(')}
  ${cut('function connect(')}
  ${cut('function decide(')}
  return {open(m,f){meta=m;frame=f;connect(m)},decide,reasons,holds,disconnect}`)(...Object.values(ctx))
 const meta={start,end:start+300,condition:cond,tokens:[...tok],tickSize:.001,min:5,rate:.05}
 api.open(meta,{exact:true,p,s300:1,threshold:0})
 const send=(msg,at)=>{now=at;sock.onmessage({data:JSON.stringify(msg)})}
 const snap=(ts,seq=1,extra=null)=>tok.map((asset_id,i)=>({event_type:'book',market:cond,asset_id,epoch:'E',seq,timestamp:ts,
   bids:[{price:i?.10:.89,size:500}],asks:[{price:i?.11:.90,size:500},...(extra&&!i?[{price:extra,size:500}]:[])]}))
 const delta=(seq,ts)=>({event_type:'price_change',market:cond,timestamp:ts,price_changes:tok.map((asset_id,i)=>({asset_id,epoch:'E',seq,price:i?.10:.89,size:400,side:'BUY'}))})
 send(snap(t0-10,1,bookLevel),t0)
 now=t0; api.decide('late',t0)
 const row=()=>ledger.db.prepare("select state,reason,hold,detail from trades where model='late' order by at").all()
 const limit=JSON.parse(row()[0]?.detail??'{}').order?.maxPrice
 send({event_type:'tick_size_change',market:cond,asset_id:'u',timestamp:t0+50,old_tick_size:'.001',new_tick_size:'.01'},t0+60)
 if(proof==='snapshot')send(snap(t0+200,1,bookLevel),t0+210)
 if(proof==='delta')send(delta(2,t0+200),t0+210)
 if(proof==='gap')send(delta(9,t0+200),t0+210)
 const a=row()[0], av1=ledger.state('late').available
 const line=`${name.padEnd(44)} limit ${limit} -> ${a.state}/${a.reason||'-'} held ${a.hold} available ${av1.toFixed(4)}`
 // second signal in the same window, after the 1.5 s cooldown
 meta.gridRx=t0+60
 if(proof!=='gap'){send(snap(t0+1690,2,null),t0+1695); now=t0+1700; api.decide('late',t0+1700)}
 const rows=row()
 console.log(line,'| orders now',rows.length,rows[1]?`second ${rows[1].state} held ${rows[1].hold}`:`(${api.reasons.late})`)
 for(const j of rel.pending)clearTimeout(j.timer)
 ledger.db.close()
 for(let k=0;k<2;k++){const l=new Ledger(file,cfg);const r=l.db.prepare("select state,hold from trades order by at").all();if(k)console.log('    after 2 restarts:',JSON.stringify(r),'available',l.state('late').available.toFixed(4));l.db.close()}
}
run('A valid book, snapshot proof')
run('B valid book, sequential delta proof',{proof:'delta'})
run('C book also off new grid (ask .905), snapshot',{bookLevel:.905})
run('D same book, limit valid on both grids',{bookLevel:.905,p:.99362})
run('E sequence gap',{proof:'gap'})

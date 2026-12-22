import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {readMarkets,pairAfter,observedAt,ARCHIVE, START, SPLIT, END, loadOracle, loadSpot, inputMarket, pairAt, lastIndex} from './market-input.mjs';
import {bankroll, reader, sweep} from './strategy.mjs';

const exactDay=END-86400;
const phases={development:[START,SPLIT,'snapshot'],holdout:[SPLIT,exactDay,'snapshot'],
  exact:[exactDay,END,'tape'],exactCross:[exactDay,END,'snapshot'],fresh:[END,END+86400,'snapshot'],
  combined:[SPLIT,END+86400,'mixed']};
const phase=process.argv[2];
assert(phases[phase]);
const [from,to,phaseModel]=phases[phase];
const exactOnly=phase==='exact'||phase==='exactCross';
const spotFeed=exactOnly?null:loadSpot(from-86400,to);
const oracleFeed=exactOnly||phase==='combined'?loadOracle():null;
const readSpot=spotFeed?reader(spotFeed):null,readOracle=oracleFeed?reader(oracleFeed):null;
const allMarkets=readMarkets().filter(m=>m.start>=from&&m.start<to);
const byStart=new Map();
for(const row of JSON.parse(fs.readFileSync('work/zerbit-history/normalized-5m.json'))){
  if(row.window<from||row.window>=to||row.side!=='BUY')continue;
  (byStart.get(row.window)??byStart.set(row.window,[]).get(row.window)).push(row);
}
const makerPrice=.46,makerSize=50,addSize=5;
const variants=[
  {id:'maker-only',post:'near',add:'none'},
  {id:'maker-opposite-timer',post:'near',add:'opposite'},
  {id:'maker-opp-lock',post:'near',add:'lock'},
  {id:'maker-momentum-linked',post:'near',add:'momentum',gate:true},
  {id:'maker-momentum-same',post:'near',add:'momentum',gate:true,side:'same'},
  {id:'maker-momentum-opposite',post:'near',add:'momentum',gate:true,side:'opposite'},
  {id:'maker-momentum-independent',post:'near',add:'momentum'},
  {id:'momentum-only',post:'none',add:'momentum'},
  {id:'maker-late-post',post:'near',postStart:30,add:'none'},
  {id:'maker-earliest',post:'any',add:'none'},
  {id:'maker-lock-2s',post:'near',add:'lock',delayMs:2000},
  {id:'maker-momentum-linked-2s',post:'near',add:'momentum',gate:true,delayMs:2000},
  {id:'maker-bounce-only',post:'bounce',add:'none'},
  {id:'maker-bounce-then-lock',post:'bounce',add:'lock'},
  {id:'maker-bounce-then-momentum',post:'bounce',add:'momentum',gate:true},
];
const bookStats={archives:0,archiveTape:0,archiveSnapshot:0,earlyMarketBooks:0,lateMarketBooks:0,availableWalletMakers:0,availableWalletSmall:0};
const runs=variants.map(variant=>({variant,events:[],unfilledAdds:0,rawMakerWindows:0,makerOverlap:0,makerMatchSide:0,
  makerMatchSideIn10Seconds:0,rawAddWindows:0,actualAddOverlap:0,actualAddMatchSideIn10Seconds:0,addedOpposite:0}));
const round=x=>Math.round(x*100)/100;
const sizeIs=(t,k)=>k==='maker'?t.role==='maker'&&Math.abs(t.price-.46)<1e-5:t.role==='taker'&&t.sizeClass==='5 USD';
const rowSide=t=>t.outcome==='Up'?0:1;

function spotAt(feed,ms){
  const second=Math.floor(ms/1000);
  for(let t=second;t>=second-4;t--){
    const i=t-feed.first;
    if(feed.rx[i]<=ms&&Number.isFinite(feed.x[i]))return feed.x[i];
  }
  return NaN;
}

function orderSize(position,s,q){
  return Math.min(position[s]+q.qty,position[1-s])-Math.min(...position)-q.cost;
}

function candidateAdd(variant,book,m,position,firstMaker,move){
  if(variant.add==='none'||((variant.gate||variant.add!=='momentum')&&!firstMaker))return null;
  const sides=[0,1];
  for(const s of sides){
    if((variant.add==='opposite'||variant.add==='lock'||variant.side==='opposite')&&s===firstMaker.side)continue;
    if(variant.side==='same'&&s!==firstMaker.side)continue;
    if(variant.add==='momentum'&&!(move*(s===0?1:-1)>=1))continue;
    const ask=book[s][3][0][0];
    if(ask>.90)continue;
    const intent={side:s,dollars:addSize,maxPrice:Math.min(.90,ask+.02)};
    const q=sweep(book[s][3],intent,m.fee);
    if(!q||q.qty+1e-8<m.minShares)continue;
    if(variant.add==='lock'&&orderSize(position,s,q)<.15)continue;
    return intent;
  }
  return null;
}

for(const m of allMarkets){
  const exact=exactOnly||(phase==='combined'&&m.start>=exactDay&&m.start<END);
  const fillModel=phaseModel==='mixed'?(exact?'tape':'snapshot'):phaseModel;
  const feed=exact?oracleFeed:spotFeed,read=exact?readOracle:readSpot;
  const file=path.join(ARCHIVE,'dec09','compact',`${m.start}.json.gz`);
  const data=exact?(fs.existsSync(file)?JSON.parse(gunzipSync(fs.readFileSync(file))):null):inputMarket(m);
  if(!data?.book?.every(b=>b.length))continue;
  const base=m.start*1000;
  const timeline=Array.from({length:291},(_,sec)=>pairAt(data.book,sec*1000));
  const feature=read.window(m.start);
  const early=timeline.slice(0,91).map((book,sec)=>book&&feature(base+sec*1000));
  const move=timeline.map((book,sec)=>book&&sec>=150?(spotAt(feed,base+sec*1000)/spotAt(feed,base+(sec-3)*1000)-1)*10000:NaN);
  const actual=byStart.get(m.start)??[];
  const actualTime=t=>exact&&data.walletTimes?.[t.tx]!=null?data.walletTimes[t.tx]:t.elapsed*1000;
  const actualMakers=actual.filter(t=>sizeIs(t,'maker')).toSorted((a,b)=>actualTime(a)-actualTime(b));
  const actualAdds=actual.filter(t=>sizeIs(t,'add')).toSorted((a,b)=>actualTime(a)-actualTime(b));
  bookStats.archives++;
  if(fillModel==='tape')bookStats.archiveTape++;
  else bookStats.archiveSnapshot++;
  bookStats.earlyMarketBooks+=Number(timeline.slice(0,91).some(Boolean));
  bookStats.lateMarketBooks+=Number(timeline.slice(150).some(Boolean));
  bookStats.availableWalletMakers+=Number(actualMakers.length>0);
  bookStats.availableWalletSmall+=Number(actualAdds.length>0);

  for(const run of runs){
    const v=run.variant,lag=v.delayMs??750;
    let order=null,firstMaker=null,firstAdd=null,adds=0,lastAttempt=-Infinity,lastAdd=-Infinity,pendingUntil=0;
    const position=[0,0];
    const record=(event,type,t)=>run.events.push({...event,type,t:base+t,start:m.start});

    function processMaker(through){
      if(!order||order.closed)return;
      const {side,rows,until}=order;
      while(order.index<rows.length&&rows[order.index][0]<=Math.min(through,until)&&order.remaining>1e-8){
        const row=rows[order.index++];
        if(row[0]<=order.t)continue;
        const size=fillModel==='tape'?row[2]:row[3].filter(([p])=>p<makerPrice).reduce((a,b)=>a+b[1],0);
        if(size<=0)continue;
        const qty=Math.min(size,order.remaining),cost=makerPrice*qty;
        record({side,qty,cost,fee:0,kind:'maker'},'fill',row[0]);
        position[side]+=qty;
        firstMaker??={side,t:row[0]};
        order.remaining-=qty;
        // A sparse snapshot is not fresh sell volume at every refresh. Use one crossing per order.
        if(fillModel==='snapshot'){
          record({},'expire',row[0]);order.closed=true;break;
        }
      }
      if(!order.closed&&(through>=until||order.remaining<=1e-8)){
        record({},'expire',through>=until?until:rows[order.index-1][0]);order.closed=true;
      }
    }

    for(let sec=0;sec<=290;sec++){
      const time=sec*1000,book=timeline[sec];
      processMaker(time);
      if(!book||time<pendingUntil)continue;
      if(v.post!=='none'&&!order&&sec>=(v.postStart??0)&&sec<=90){
        const asks=book.map(x=>x[3][0][0]);
        const cheaper=asks[0]===asks[1]?null:asks[0]<asks[1]?0:1;
        const f=early[sec],sign=cheaper===0?1:-1;
        const bounce=f&&f.moveBps*sign<0&&f.m15*sign>=.5;
        if(cheaper!=null&&asks[cheaper]>makerPrice&&(v.post==='any'||asks[cheaper]<=.52)&&(v.post!=='bounce'||bounce)){
          const arrival=time+lag,next=pairAfter(data.book,arrival);
          pendingUntil=next?observedAt(next):arrival+2500;
          if(next&&next[cheaper][3][0][0]>makerPrice){
            const rows=fillModel==='tape'?data.prints[cheaper]:data.book[cheaper];
            order={side:cheaper,t:pendingUntil,until:Math.min(arrival+120000,180000),remaining:makerSize,rows,
              index:lastIndex(rows,pendingUntil)+1,closed:false};
            record({side:cheaper,reserve:makerSize*makerPrice},'post',pendingUntil);
          }
        }
      }
      if(sec<150||adds>=2||sec-lastAdd<20||sec-lastAttempt<2)continue;
      const intent=candidateAdd(v,book,m,position,firstMaker,move[sec]);
      if(!intent)continue;
      lastAttempt=sec;
      const arrival=time+lag;
      const next=pairAfter(data.book,arrival),q=next&&sweep(next[intent.side][3],intent,m.fee);
      pendingUntil=next?observedAt(next):arrival+2500;
      processMaker(pendingUntil);
      if(!q||q.qty+1e-8<m.minShares){
        run.unfilledAdds++;continue;
      }
      record({side:intent.side,...q,kind:'add',requiresMaker:v.gate||v.add!=='momentum'},'fill',pendingUntil);
      position[intent.side]+=q.qty;
      firstAdd??={side:intent.side,t:pendingUntil};
      if(firstMaker&&firstMaker.side!==intent.side)run.addedOpposite++;
      adds++;lastAdd=sec;
    }
    if(order||firstAdd)run.events.push({type:'settle',t:m.settledMs,start:m.start,winner:m.winner});
    if(firstMaker){
      run.rawMakerWindows++;
      if(actualMakers.length){
        run.makerOverlap++;
        const matchSide=firstMaker.side===rowSide(actualMakers[0]);
        run.makerMatchSide+=Number(matchSide);
        run.makerMatchSideIn10Seconds+=Number(matchSide&&Math.abs(firstMaker.t-actualTime(actualMakers[0]))<=10000);
      }
    }
    if(firstAdd){
      run.rawAddWindows++;
      run.actualAddOverlap+=Number(actualAdds.length>0);
      run.actualAddMatchSideIn10Seconds+=Number(actualAdds.some(t=>firstAdd.side===rowSide(t)&&Math.abs(firstAdd.t-actualTime(t))<=10000));
    }
  }
}

function settleLedger({variant,events,...matches}){
  const positions=new Map(),reserves=new Map(),blocked=new Set();
  let free=bankroll,peak=bankroll,pnl=0,dd=0,fees=0,cost=0,posts=0,missedFunding=0,windows=0,addAfterMaker=0;
  let totalMakerShares=0;
  const fills={maker:0,add:0},profit={maker:0,add:0},daily={},makerWindows=new Set(),addWindows=new Set();
  for(const e of events.toSorted((a,b)=>a.t-b.t)){
    if(e.type==='post'){
      if(free+1e-6<e.reserve){missedFunding++;blocked.add(e.start);continue;}
      free-=e.reserve;reserves.set(e.start,e.reserve);posts++;continue;
    }
    if(e.type==='expire'){
      free+=reserves.get(e.start)??0;reserves.delete(e.start);continue;
    }
    if(e.type==='fill'){
      if(e.kind==='maker'){
        if(blocked.has(e.start))continue;
        const reserve=reserves.get(e.start);
        assert(reserve!=null&&reserve+1e-6>=e.cost);
        reserves.set(e.start,reserve-e.cost);makerWindows.add(e.start);totalMakerShares+=e.qty;
      }else{
        if(e.requiresMaker&&!makerWindows.has(e.start))continue;
        if(free+1e-6<e.cost){missedFunding++;continue;}
        free-=e.cost;addWindows.add(e.start);addAfterMaker+=Number(makerWindows.has(e.start));
      }
      fees+=e.fee;cost+=e.cost;fills[e.kind]++;
      (positions.get(e.start)??positions.set(e.start,[]).get(e.start)).push(e);continue;
    }
    const rows=positions.get(e.start);
    if(!rows)continue;
    let windowPnl=0;
    for(const row of rows){
      const payout=row.side===e.winner?row.qty:0;
      free+=payout;windowPnl+=payout-row.cost;profit[row.kind]+=payout-row.cost;
    }
    positions.delete(e.start);windows++;pnl+=windowPnl;
    const day=new Date(e.start*1000).toISOString().slice(0,10);
    daily[day]=(daily[day]??0)+windowPnl;
    peak=Math.max(peak,bankroll+pnl);dd=Math.max(dd,peak-bankroll-pnl);
  }
  assert.equal(positions.size,0);
  assert.equal(reserves.size,0);
  assert(Math.abs(free-bankroll-pnl)<1e-5);
  return {variant,posts,windows,makerWindows:makerWindows.size,addWindows:addWindows.size,addAfterMaker,fills,
    totalMakerShares:round(totalMakerShares),pnl:round(pnl),endingBalance:round(free),maxRealizedDrawdown:round(dd),
    cost:round(cost),fees:round(fees),componentPnl:{maker:round(profit.maker),add:round(profit.add)},
    missedFunding,daily,...matches};
}

const results=runs.map(settleLedger);
for(const row of results){
  if(!row.missedFunding&&row.variant.post==='near'&&row.variant.postStart==null&&(row.variant.delayMs??750)===750){
    const base=results[0];
    assert.equal(row.posts,base.posts);assert.equal(row.makerWindows,base.makerWindows);
    assert.equal(row.componentPnl.maker,base.componentPnl.maker);
  }
  if(row.variant.gate||['lock','opposite'].includes(row.variant.add))assert.equal(row.fills.add,row.addAfterMaker);
}
const output={period:[new Date(from*1000),new Date(to*1000)],phase,fillModel:phaseModel,
  feed:[spotFeed?.name,oracleFeed?.name].filter(Boolean).join(' / '),bankroll,bookStats,results};
fs.writeFileSync(path.join(ARCHIVE,`maker-pair-replay-${phase}.json`),JSON.stringify(output,null,2));
console.log({phase,bookStats});
console.table(results.map(r=>({name:r.variant.id,posts:r.posts,maker:r.makerWindows,add:r.fills.add,balance:r.endingBalance,
  pnl:r.pnl,dd:r.maxRealizedDrawdown,makerPnl:r.componentPnl.maker,addPnl:r.componentPnl.add,nearMaker:r.makerMatchSideIn10Seconds,
  overlap:r.makerOverlap,nearAdd:r.actualAddMatchSideIn10Seconds})));

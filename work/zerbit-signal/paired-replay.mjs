import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {ARCHIVE,loadSpot,inputMarket,pairAt,pairAfter,readMarkets} from './market-input.mjs';
import {probe,intent,qualify,stats,maxAge,guarded} from './paired-core.mjs';
const a=readMarkets(),all={},journal=[];
const latency=Number(process.argv[2]??0),ageLimit=Number(process.argv[3]??maxAge);
const suffix=latency||ageLimit!==maxAge?'-'+latency+'-'+ageLimit:'';
const report=(arr,keys)=>{
 const valid=arr.filter(r=>r.lag750.reason!=='no_fresh_book');
 const common=valid.filter(r=>r.lag750.fill);
 return {...Object.fromEntries(keys.map(k=>[k,stats(arr,k)])),missing:arr.length-valid.length,capOrDepth:valid.length-common.length,
  validInstant:stats(valid,'instant'),commonInstant:stats(common,'instant'),
  ...(arr[0]?.order.dollars?{guardedInstant:stats(guarded(arr,'instant'),'instant'),guarded750:stats(guarded(arr,'lag750'),'lag750')}:{})};
};
const date=t=>new Date(t*1000).toISOString().slice(5,10);
for(const [lo,hi] of [['08-15','08-21'],['11-17','11-22'],['11-23','12-02'],['12-03','12-08'],['12-09','12-09'],['12-10','12-10'],['12-11','12-11']]){
 const markets=a.filter(m=>date(m.start)>=lo&&date(m.start)<=hi&&[0,1].includes(m.winner));
 const first=markets[0].start;
 const x=lo==='12-11'?new Float64Array(86400).fill(NaN):loadSpot(first,markets.at(-1).start+300).x;
 if(lo==='12-11')for(const [t,p] of JSON.parse(fs.readFileSync(ARCHIVE+'/spot/audit-1s.json')).closes)x[t-first]=p;
 const late=[],early=[];let count=0,raw=0,noBook=0;
 for(const m of markets){
   const file=ARCHIVE+'/dec09/compact/'+m.start+'.json.gz';
   const d=lo==='12-09'&&fs.existsSync(file)?JSON.parse(gunzipSync(fs.readFileSync(file))):inputMarket(m);
   if(!d)continue;
   count++;
   const prior=[];let tried=false;
   for(let sec=15;sec<=255;sec++){
     const i=m.start-first+sec-1,move=(x[i]/x[i-3]-1)*10000;
     const isEarly=sec<150;
     if(!Number.isFinite(move)||Math.abs(move)<2||(isEarly?tried:!qualify(sec,move,prior)))continue;
     const side=move>0?0:1, levels=lag=>{
       const t=sec*1000+latency;
       const both=lag?pairAfter(d.book,t+lag):pairAt(d.book,t,ageLimit);
       if(!both)return;
       if(latency&&(!both.every(r=>r[1]>0)||!both.every((r,i)=>Math.abs(r[1]+both[1-i][3][0][0]-1)<1e-7)))return;
       return both[side][3];
     };
     if(!isEarly)raw++;
     const book=levels(0);
     if(!book){if(!isEarly)noBook++;continue}
     const order=isEarly?{shares:50,maxPrice:.46}:intent(book);
     if(!order)continue;
     const test=lag=>probe(levels(lag),order,m.fee,m.minShares);
     const instant=test(0);
     if(!instant.fill)continue;
     if(isEarly)tried=true;else prior.push(sec);
     const row={start:m.start,sec,side,move,order,rate:m.fee,instant,lag175:test(175),lag750:test(750),lag2000:test(2000),payouts:m.winner?[0,1e6]:[1e6,0],settledMs:m.settledMs??(m.start+300)*1000};
     (isEarly?early:late).push(row);journal.push(row);
   }
 }
 const keys=['instant','lag175','lag750','lag2000'];
 all[lo]={lo,hi,markets:markets.length,count,raw,noBook,late:report(late,keys),early:report(early,keys)};
 console.log(lo,count,late.length,early.length);
 fs.writeFileSync(ARCHIVE+'/paired-results'+suffix+'.json',JSON.stringify(all,(k,v)=>typeof v==='number'?+v.toFixed(3):v,2));
}
fs.writeFileSync(ARCHIVE+'/paired-trades'+suffix+'.json',JSON.stringify(journal));

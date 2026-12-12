import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';

const output='work/zerbit-paper-bundle';
await fs.mkdir(output,{recursive:true});
const root='work/zerbit-history';
const normalized=JSON.parse(await fs.readFile(`${root}/normalized-5m.json`));
const coverage=JSON.parse(await fs.readFile(`${root}/coverage.json`));
const ids=new Map();
const slugs=[];
const periods={regime:Date.parse('2026-11-02T00:00:00+03:00')/1000,'30d':1794331843,'7d':1796319043};
const fills=[];
for(const t of normalized.filter(t=>t.ts>=periods.regime)) {
  assert(t.side==='BUY'&&['Up','Down'].includes(t.outcome));
  if(!ids.has(t.condition)){ids.set(t.condition,ids.size);slugs.push(`btc-updown-5m-${t.window}`);}
  const cost=Math.round(t.net*1e6), qty=Math.round(t.qty*1e6);
  assert(Math.abs(cost-t.net*1e6)<1e-3&&Math.abs(qty-t.qty*1e6)<1e-3,'Unexpected data precision');
  fills.push([t.ts,ids.get(t.condition),t.outcome==='Up'?0:1,cost,qty,t.role,t.price,t.sizeClass]);
}
const outcomes=new Map(JSON.parse(await fs.readFile(`${root}/resolutions-current-regime.json`)).map(x=>[x.condition_id,x]));
const resolutions=[...ids.keys()].map(id=>{
  const r=outcomes.get(id);
  assert(r?.status==='resolved');
  return [Date.parse(r.resolved_at)/1000,...r.payouts];
});
for(const [ts,id] of fills) assert(ts<=resolutions[id][0],'Observed fill after official resolution');
const tape={schemaVersion:1,sourceWallet:coverage.user,through:coverage.end,periods,
  columns:['unixSeconds','marketIndex','outcomeIndex','totalCashMicros','sharesMicros','liquidityRole','price','sizeClass'],slugs,resolutions,fills};
const config={mode:'historical_paper',startingCashMicros:4114000000,fillSizeMultiplier:1,
  sizingHypothesis:{requiresIndependentSideAndEntrySignal:true,
    maker:{limitPrice:.46,targetShares:50},
    earlyTaker:{maxPrice:.46,targetShares:50,typicalMaximumEntriesPerMarket:1},
    addTaker:{targetPreFeeNotionalUSD:5,typicalEarliestSeconds:150},
    note:'These are targets for a future strategy test. The observed-fill replay does not apply or validate entry rules.'}};
await fs.writeFile(`${output}/paper-tape.json.gz`,gzipSync(JSON.stringify(tape),{level:9}));
await fs.writeFile(`${output}/paper-settings.json`,JSON.stringify(config,null,2)+'\n');
await fs.copyFile('work/paper-account.mjs',`${output}/paper-account.mjs`);
await fs.copyFile(`${root}/sizing.json`,`${output}/sizes-by-side.json`);
console.log({fills:fills.length, markets:ids.size, startUTC:new Date(periods.regime*1000).toISOString(), endingUTC:new Date(coverage.end*1000).toISOString()});

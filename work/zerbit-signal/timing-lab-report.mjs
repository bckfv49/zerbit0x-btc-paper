import assert from 'node:assert/strict';
import fs from 'node:fs';

const phases=['train','holdout','oracle','fresh'];
const results=Object.fromEntries(phases.map(phase=>[phase,JSON.parse(fs.readFileSync(`work/zerbit-signal/timing-lab-${phase}.json`))]));
const run=(phase,id)=>results[phase].strategies.find(row=>row.id===id);
assert.equal(run('holdout','current').pnl,-3711.04);
assert.equal(results.oracle.dataStats.archive,288);
for(const phase of phases){
  const result=results[phase];
  assert.equal(result.bankroll,4114);
  for(const row of result.strategies){
    assert(Math.abs(result.bankroll+row.pnl-row.cash)<0.011);
    assert.equal(row.fills,Object.values(row.fillsByKind).reduce((a,b)=>a+b,0));
    assert(row.reusedArrivalSnapshot<=row.fills);
    assert(row.timing.within10SecAndSameSide<=row.timing.sameSide);
    assert(row.timing.sameSide<=row.timing.walletOverlap);
    assert(row.cash>=0);
  }
  const checks=Object.values(result.tests).flatMap(Object.values);
  assert(checks.every(row=>row.atEntry<=row.matched&&row.atControl<=row.matched));
}
const reviewed=results.fresh.configurations.filter(config=>config.id!=='control-none');
assert(reviewed.every(config=>run('oracle',config.id).pnl<0&&run('fresh',config.id).pnl<0));
const data={
  timezone:'UTC',
  wallet:'0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe',
  sources:{
    fills:'https://data-api.polymarket.com/v2/activity?user=0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe',
    mogBook:'https://github.com/Szarbon/mogbot-clob-data',
    fullBookAndChainlink:'https://github.com/Ligengxin96/polymarket-data-samples/releases/tag/samples-2026-12-09',
    binanceSpot:'https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/',
    fees:'https://docs.polymarket.com/trading/fees',
  },
  methodology:{
    sizing:'Independent $4,114 start for each run. Early entries use 50 shares with a $0.46 price cap; late entries use $5 gross before fees. Coverage and feature requirements differ by model. New variants with late legs cap these at two per market.',
    matching:'Taker fills of 50 shares in seconds 10 to <150 and approximately $5 in seconds 150 to 290. One other second from the same market, side and phase, picked by increasing absolute separation in a preset order within 15 to 55 seconds. Ask prices differ by at most $0.04 and wallet actions of either clip size are excluded near the control. Denominators vary with data availability. Counts are descriptive, with repeated fills in some five-minute markets.',
    timestamp:'The Dec 9 matched observations use wallet transaction joins to exchange WebSocket prints and sample 250 ms before the print. Other matched observations use the public trade elapsed second minus 3 seconds. Dec 10 is a PnL holdout; its overlap fields only include wallet history available through part of that day.',
    simulation:'Historical Polymarket order book, only snapshots observed at or before decision and at or before simulated arrival, max 3.25 s old. All-or-none fills, latest available arrival depth, fees and settled market outcome. No passive fills or rebate inference. The same snapshot sometimes supplies the decision and the arrival ladder; the data do not establish that the real order would have executed at modeled prices.',
    periods:'Nov 23–Dec 2 for development; Dec 3–8 is the previously studied holdout; Dec 9 is a separate higher-resolution diagnostic day; Dec 10 is an additional holdout for primary rules. Momentum-only follow-ups are exploratory on all available data.',
    drawdown:'Maximum drop in cumulative realized equity from its prior high after settlement, including the initial balance as the first high. Intramarket marks are omitted.',
  },
  results,
};
const output='outputs/zerbit0x-timing-hypotheses.json';
fs.writeFileSync(output,`${JSON.stringify(data,null,2)}\n`);
assert.equal(JSON.parse(fs.readFileSync(output)).results.holdout.strategies.length,13);
console.table(phases.flatMap(phase=>['edge-filter','momentum-50-only'].map(id=>{
  const row=run(phase,id);
  return {phase,id,pnl:row.pnl,fills:row.fills,sameSnapshot:row.reusedArrivalSnapshot};
})));
console.log(output);

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ARCHIVE, START} from './market-input.mjs';

const select=JSON.parse(fs.readFileSync(path.join(ARCHIVE,'separate-signal-shortlist.json')));
const phases=[...select.selectionPeriods,...select.reservedPeriods];
const read=(p)=>JSON.parse(fs.readFileSync(path.join(ARCHIVE,`separate-signal-${p}.json`)));
const archive=Object.fromEntries(phases.map(p=>[p,read(p)]));
const runs=(p,id)=>archive[p].results.find(x=>x.variant.id===id);
assert.equal(archive.unseen.coverage.archived,752);
assert.equal(archive.latest.coverage.archived,85);
assert.equal(new Date(archive.unseen.period[1]).getTime()/1000,START);
for(const p of phases){
  const {bankroll,results,coverage}=archive[p];
  assert.equal(bankroll,4114);
  assert(coverage.archived<=coverage.expected);
  assert(coverage.first90s<=coverage.archived&&coverage.lateBook<=coverage.archived);
  for(const x of results){
    for(const run of [x.base,x.stress]){
      assert.equal(run.blocked,0);
      assert(Math.abs(bankroll+run.pnl-run.endingBalance)<.011);
      assert(Math.abs(Object.values(run.daily).reduce((a,b)=>a+b,0)-run.pnl)<=.055);
      if(x.variant.leg==='maker'){
        assert(run.qty<=run.posts*50);
        assert.equal(run.fees,0);
      }else{
        assert.equal(run.posts,0);
        assert(Math.abs(run.cost-run.fees-run.fills*5)<.011);
      }
    }
    assert.equal(x.alignment.extra+x.alignment.timeSide,x.alignment.windows);
    assert(x.alignment.timeSide<=x.alignment.overlap);
    assert(x.alignment.overlap<=x.alignment.wallet);
  }
}
const comparison={};
for(const leg of ['maker','taker']){
  const {reference,rules}=select[leg];
  comparison[leg]={};
  for(const p of select.reservedPeriods){
    const ref=runs(p,reference);
    comparison[leg][p]={reference:ref.base,referenceAlignment:ref.alignment,variants:{}};
    for(const name of Object.keys(rules)){
      const {base,stress,alignment}=runs(p,name);
      comparison[leg][p].variants[name]={base,stress,alignment,excessWindowsReduced:ref.alignment.extra-alignment.extra};
    }
  }
}
const document={
  timezone:'UTC',
  initialBalanceUsd:4114,
  frozenSelection:select,
  methodology:{
    wallet:'Лимитки — maker BUY по 46¢. Покупки на $5 — taker BUY с номиналом $5 ±1¢. Для сравнения независимых покупок целевой пример определяется ретроспективно: только окна, где у кошелька за весь рынок отсутствует maker-исполнение по 46¢. Сам бот историю кошелька не использует. Maker-исполнения не раскрывают исходное время выставления и отмену лимитной заявки.',
    alignment:'Счётчик совпадений по стороне и времени требует, чтобы первое бумажное исполнение было в пределах 15 секунд от фактического исполнения кошелька той же стороны в том же окне. Лишнее окно — бумажное исполнение без такого совпадения. Это метрика воспроизведения, не метрика убыточных сделок. В архиве без точной ленты время кошелька доступно с секундной точностью. У неполных окон возможны пропуски стакана.',
    makerReplay:'Одна виртуальная заявка 50 долей в рынке по 46¢, post-only, на исход с меньшим ask. Базовый ask выше 46¢ и до 52¢, постановка в первые 90 секунд окна, истечение через 120 секунд или на 180-й секунде. Короткий вариант использует 15–75-ю секунды и 25 секунд жизни. Тест возврата цены требует ask ≤46¢ пятью секундами раньше. Фильтр очереди пропускает лучший bid ниже 46¢ либо лучший bid в 46¢ с объёмом ≤150 долей. 9 декабря maker исполняется по объёму SELL-принтов строго под лимитом. На новых датах используется одно наблюдение доступного объёма с ask строго ниже 46¢, после чего бумажная заявка снимается. Это приближение, а не наблюдение места заявки в очереди.',
    takerReplay:'Покупка на $5 до комиссии, в сторону изменения BTC за 3 секунды. Базовый порог 1 б.п. (0,01%), секунды 150–290 и максимальная цена 90¢. Вариант с диапазоном проверяет котировку 23–75¢ при сигнале в секундах 155–255. Усиленный вариант требует 2 б.п. Фильтр расчётного преимущества требует, чтобы вероятность выплаты по модели была выше цены доли с комиссией хотя бы на 4 п.п. Максимум две сделки в окне с интервалом 20 секунд, размер и доступный ask-объём проверяются повторно при виртуальном исполнении.',
    execution:'Только полученные к моменту решения или исполнения записи стакана не старше 3,25 с. Основной сценарий 750 мс, стресс 2 секунды. Комиссии по метаданным каждого рынка, без вознаграждений ликвидности. Баланс стартует с $4 114 отдельно для каждой ноги, периода и сценария. Выплаты по официальным исходам, просадка по реализованному капиталу после выплат.',
    holdout:'Конфигурации и список основных гипотез зафиксированы до прогонов архивов 20–22 ноября и 11 декабря. 20–22 ноября раньше не использовались в стаканных прогонах, хронологически лежат до выборки разработки. 11 декабря охватывает только доступную часть суток до завершения последнего архивного окна в 07:55 UTC. Точная лента 9 декабря и снимки в новых периодах различаются по полноте, особенно в первые 90 секунд.',
  },
  sources:{
    wallet:'https://polymarket.com/@zerbit0x',
    walletOrders:'https://docs.polymarket.com/trading/realtime-order-updates',
    book:'https://github.com/Szarbon/mogbot-clob-data/tree/2b8d8daac502cf3688e40b997c02f1a785f2734b/recordings',
    exactBook:'https://github.com/Ligengxin96/polymarket-data-samples/releases/tag/samples-2026-12-09',
    fee:'https://docs.polymarket.com/trading/fees',
    spot:'https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/',
  },
  comparison,
  allResults:archive,
};
const output='outputs/zerbit0x-separate-signals-holdout.json';
fs.writeFileSync(output,`${JSON.stringify(document,null,2)}\n`);
assert.equal(JSON.parse(fs.readFileSync(output)).allResults.latest.results.length,19);
console.log(output,fs.statSync(output).size);

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ARCHIVE} from './market-input.mjs';

const read=name=>JSON.parse(fs.readFileSync(path.join(ARCHIVE,`maker-pair-${name}.json`)));
const wallet=read('wallet');
const phases=['development','holdout','exact','exactCross','fresh','combined'];
const replay=Object.fromEntries(phases.map(p=>[p,read(`replay-${p}`)]));
const byPhase=(p,id)=>replay[p].results.find(r=>r.variant.id===id);
for(const slice of Object.values(wallet)){
  const {coverage,pair}=slice;
  assert.equal(coverage.clipWindowsWithoutMaker+pair.coOccurrence,coverage.clipWindows);
  assert.equal(pair.firstMakerBeforeFirst5+pair.first5BeforeFirstMaker+pair.first5Tie,pair.coOccurrence);
  assert.equal(pair.oppositeMaker+pair.sameSideAsMaker+pair.ambiguousMakerSide,pair.postMakerClips);
  assert.equal(slice.pnl.withEarlierMaker.n,pair.postMakerClips);
}
assert.equal(wallet.exactDay.coverage.exactMakerMatches,wallet.exactDay.distribution.makerFillQty.n);
for(const phase of Object.values(replay)){
  assert.equal(phase.bankroll,4114);
  for(const row of phase.results){
    assert(Math.abs(row.endingBalance-phase.bankroll-row.pnl)<.011);
    assert(Math.abs(row.componentPnl.maker+row.componentPnl.add-row.pnl)<.011);
    assert.equal(row.missedFunding,0);
    assert(row.totalMakerShares<=row.posts*50);
  }
}
for(const row of replay.combined.results){
  const slices=['holdout','exact','fresh'].map(p=>byPhase(p,row.variant.id));
  assert(Math.abs(slices.reduce((n,r)=>n+r.pnl,0)-row.pnl)<=.021);
  assert.equal(slices.reduce((n,r)=>n+r.fills.add,0),row.fills.add);
}
assert.equal(replay.exact.bookStats.archives,288);
const document={
  wallet:'0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe',timezone:'UTC',
  method:{
    wallet:'Maker BUY по 46¢ и taker BUY с номиналом около $5 по истории кошелька. Исполнение лимитки устанавливает момент, к которому заявка уже стояла. Выставление, отмена и неисполненные заявки доступны в приватном потоке их владельца. За 9 декабря время исполнений сопоставлено с публичными WebSocket-сделками по хешу транзакции. В другом архиве время из публичной истории с точностью до секунды. Равные отметки времени не считаются подтверждённой очередностью.',
    walletAnalysis:'Группировка по одному рынку BTC Up/Down на 5 минут. Поздняя покупка начинается с 150-й секунды. Контрольные секунды для $5: тот же рынок, сторона и инвентарь, близкая котировка ±4¢, смещение 15–55 секунд. Повторные сделки в одном рынке зависимы. Вклад покупок в PnL по официальной выплате и фактическим ценам кошелька является описательным. Диапазоны period — начало включительно, конец исключительно.',
    post:'50 долей по 46¢ на одной стороне, которая дешевле по ask. Базовое правило выставляет post-only при ask выше 46¢ и до 52¢, в первые 90 секунд окна, при доступном стакане и с задержкой 750 мс. Заявка живёт максимум 120 секунд и истекает не позже 180-й секунды окна. Альтернативы начинают с 30-й секунды, снимают верхний фильтр по ask либо требуют отскока BTC к выбранной стороне: BTC против стороны относительно цены открытия, импульс последних 15 секунд ≥0,5 б.п. к стороне.',
    makerReplay:'9 декабря бумажная заявка получает объём по агрессивным SELL-принтам строго ниже 46¢ на той же стороне, пока заявка стоит. Для рядов со снимками один проход ask строго ниже 46¢ после постановки, по наблюдаемому на снимке объёму. Данных о месте в очереди и отменах недостаточно для точного воспроизведения. exactCross повторяет 9 декабря со снимочным приближением и той же ценой BTC.',
    add:'Докупки на $5 до комиссии, в секундах 150–290, максимум два входа, 20 секунд между успешными входами, до 90¢ с допуском 2¢ от текущего ask. Варианты: противоположная сторона по времени, улучшение выплаты при худшем исходе минимум на $0,15 с учётом стоимости покупки, либо движение BTC за три секунды минимум 1 б.п. в сторону покупки. Проверяются варианты с обязательным своим maker-исполнением и с независимым входом. Сигнал и цены исполнения используют последнюю запись не старше 3,25 с. Проверяется доступный объём после задержки. Рыночные комиссии включены, вознаграждения за ликвидность исключены.',
    cash:'Начальный виртуальный баланс $4 114. Деньги резервируются при постановке лимитки, остаток высвобождается при истечении. Позиции держатся до официальной выплаты. Просадка считается по реализованному капиталу после выплат, без внутримаркетной переоценки. combined — единый баланс с 3 по 10 декабря, с лентой сделок 9 декабря и приближением по снимкам в другие дни. Для сигнала BTC 9 декабря использован Chainlink, в другие дни Binance BTCUSDT. Кошелёк на 10 декабря доступен за часть суток, финансовый прогон покрывает весь доступный архив.',
  },
  sources:{
    wallet:'https://polymarket.com/@zerbit0x',
    activity:'https://data-api.polymarket.com/v2/activity?user=0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe',
    privateOrders:'https://docs.polymarket.com/trading/realtime-order-updates',
    bookTape:'https://github.com/Ligengxin96/polymarket-data-samples/releases/tag/samples-2026-12-09',
    snapshots:'https://github.com/Szarbon/mogbot-clob-data',
    fees:'https://docs.polymarket.com/trading/fees',
  },
  walletResults:wallet,replay,
};
const file='outputs/zerbit0x-maker46-and-taker5.json';
fs.writeFileSync(file,`${JSON.stringify(document,null,2)}\n`);
assert.equal(JSON.parse(fs.readFileSync(file)).replay.combined.results.length,15);
console.log(file,fs.statSync(file).size);
console.log(JSON.stringify({walletWeekPnl:wallet.week.pnl,exactDayPnl:wallet.exactDay.pnl}));

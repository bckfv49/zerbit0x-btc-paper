import fs from 'node:fs';
import {ARCHIVE} from './market-input.mjs';
import assert from 'node:assert/strict';
const load=k=>JSON.parse(fs.readFileSync(ARCHIVE+'/latency-'+k+'.json'));
const {sets,lags,execution}=load('grid'),tw=load('twap');
assert.equal(sets.original09.big[0].pnl,203.08229);
assert.equal(execution,'first-after-v1');
for(const set of Object.values(sets))for(const leg of ['big','small']){
 for(const t of lags)if(t>0)assert.equal(set[leg][t].same,0);
}
const cases={
 full09_213:'9 декабря · исходные снимки · Binance 213 мс',
 original09:'9 декабря · прежняя модель · Binance 0 мс',
 nov213:'17–19 ноября · редкие снимки · Binance 213 мс',
 aug213:'15–21 августа · редкие снимки · Binance 213 мс',
 full09_190:'9 декабря · исходные снимки · Binance 190 мс',
 full09:'9 декабря · исходные снимки · Binance 200 мс',
 full09_210:'9 декабря · исходные снимки · Binance 210 мс',
 full09_250:'9 декабря · исходные снимки · Binance 250 мс',
 originalAll:'Все 32 даты · прежняя модель · Binance 0 мс'
};
const names={base:'Без TWAP',observedagree:'TWAP по направлению',observededge:'TWAP по дистанции и времени',fastagree:'TWAP по направлению, доставка за 200 мс',fastedge:'TWAP по дистанции и времени, доставка за 200 мс',baseKnown:'Без фильтра, только при доступной модели TWAP',first:'Одна покупка без TWAP',guarded:'Вторая при снижении риска без TWAP'};
const records=[];
for(const [k,desc] of Object.entries(cases))for(const leg of ['big','small'])for(const t of lags){
 const v=sets[k][leg][t],w=tw[k]?.[leg]?.[t];
 if(w)assert(Math.abs(w.base.pnl-v.pnl)<.001,'Regenerate latency-twap.mjs after latency-grid.mjs');
 assert.equal(v.signals,v.n+v.miss+v.missing);
 for(const [key,name] of Object.entries(names)){
  const r=key==='base'?v:key==='baseKnown'?w?.observededge.baseKnown:w?.[key]??v[key];
  if(!r)continue;
  assert(Math.abs(4114+r.pnl-r.balance)<.001);
  records.push([desc,leg==='big'?'50 долей':'5 USD',name,t,...(['first','guarded'].includes(key)?[null,null,null]:[r.signals,r.missing,r.signals-r.n-r.missing]),r.n,r.pnl,r.balance,r.dd]);
 }
}
const header=['Сценарий','Размер','Фильтр','Задержка после сигнала, мс','Сигналы','Нет свежих данных','Цена или объём','Покупки','Результат, USD','Баланс, USD','Макс. просадка, USD'];
fs.writeFileSync('outputs/BTC-latency.csv','\ufeff'+[header,...records].map(row=>row.map(x=>typeof x==='number'?String(+x.toFixed(5)).replace('.',','):x).join(';')).join('\r\n'));
const title='BTC Up/Down · Задержка и TWAP';
const opts=a=>a.map(x=>'<option>'+x+'</option>').join('');
const html=`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:auto;padding:3vw;max-width:1080px;color:#192637;background:#f4f6fb;font:16px/1.5 system-ui}h1,h2{line-height:1.2;letter-spacing:-.03em}h2{font-size:21px;margin-top:30px}small{color:#536489}section{border:1px solid #d6deed;background:white;padding:15px;margin-top:14px;border-radius:12px;overflow:auto}select{font:inherit;max-width:100%;margin:4px;padding:8px;color:#173b60;border:1px solid #bdc9e0;border-radius:6px}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;white-space:nowrap}td,th{padding:7px;text-align:right;border-bottom:1px solid #e6ecf5}th{font-size:13px;color:#526282}td:first-child,th:first-child{text-align:left}tr.focus{background:#e8f3ff;font-weight:650}a{color:#244abe}.pos{color:#087553}.neg{color:#ac3033}p{max-width:90ch}</style>
<small>ИССЛЕДОВАНИЕ · 12 ДЕКАБРЯ 2026 · ВИРТУАЛЬНЫЕ СДЕЛКИ</small>
<h1>${title}</h1>
<p>Каждый вариант стартует с $4 114. Часы архивов в UTC. Основная проверка охватывает 288 пятиминутных рынков 9 декабря. Задержка в таблице прибавляется после получения сигнала Binance.</p>
<section><select id="a" aria-label="Архив">${opts(Object.values(cases))}</select><select id="b" aria-label="Объём">${opts(['50 долей','5 USD'])}</select><br><select id="c" aria-label="Фильтр"></select> <label><input id="d" type="checkbox"> Все интервалы</label>
<table><thead><tr>${['мс','Сигналы','Нет данных','Цена / объём','Покупки','Итог, $','Баланс, $','Просадка, $'].map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody id="data"></tbody></table>
<p><small>175 мс выделены как приблизительный сценарий пути заявки. При активной задержке биржи 50 и 100 мс недостижимы, а 150 мс не учитывают сеть. Прочерк означает, что показатель не рассчитывался.</small></p></section>
<h2>Что измерено на VPS</h2>
<p>12 декабря, 00:10:10–00:13:55 МСК, часы синхронизированы. Из 222 закрытых секундных свечей 17 пришли позднее 500 мс. Медиана 213 мс, 95-й процентиль 692 мс. В 197 случаях измерено получение цены по свежему стакану, включая расчёт глубины. Медиана вычисления 0,091 мс. За период только один сигнал полностью прошёл фильтры. Торговые заявки не отправлялись.</p>
<p>Для 113 запросов к публичному /time медиана туда и обратно составила 48,31 мс. При симметричном пути половина этого времени плюс 150 мс удержания дают около 175 мс после решения. Обработка торговой заявки, подпись, очередь и ответ биржи не измерены. Реальное исполнение может быть позже или не состояться.</p>
<h2>Как читать результаты</h2>
<p>Вход на 50 долей моделируется при импульсе Binance от 0,02% за 3 секунды с 15-й по 149-ю секунду. Требуется полный объём до 46¢. Покупки на $5 до комиссии моделируются со 155-й по 255-ю секунду при цене 23–75¢, максимум на 2¢ выше первой цены и до 75¢. Не более двух возможностей с интервалом 20 секунд. Варианты с ограничением повторного входа считаются по тому же потоку.</p>
<p>Для чистого сравнения задержек возможности фиксируются до моделирования исполнения. Нет повторных попыток взамен пропусков. Позднее улучшение цены по первоначально недоступному сигналу не создаёт новую сделку. Ставка комиссии для августа и 17–19 ноября равна 0,07, для декабря 0,05, округление суммарно до пяти знаков. Позиции held to settlement. Просадка от максимума по закрытым окнам. Подписка и расходы VPS в прибыль не включены.</p>
<p>Для 9 декабря проверены 860 888 исходных снимков и 1 164 556 обновлений лучших цен. Если свежий снимок противоречит более новой котировке, покупка не засчитывается. В прежней модели оставался последний снимок в каждом 250-мс интервале. Обе модели используют доступные к моменту решения данные и ограничение возраста в 500 мс. Для исполнения нужен первый снимок после прибытия заявки или точно в момент её прибытия. Нулевая задержка показывает цену решения. Для редких снимков ожидание до 2,5 секунды. По ним нельзя сравнивать задержки меньше секунды. Объём между обновлениями мог измениться. Это симуляция без влияния своих заявок на рынок. На других датах архив разрежен, поэтому общие результаты ненадёжны.</p>
<h2>Что проверяет TWAP</h2>
<p>Первый фильтр требует совпадения направления с отклонением Chainlink TWAP от начала окна. Второй оценивает шанс по расстоянию до порога и разбросу изменений за похожее время на предыдущих двух часах. Используется нормальное приближение, минимум 20 наблюдений, порог преимущества 3 процентных пункта после комиссии по доступной цене. Сигналы без достаточной истории исключаются. Для сравнения на единой выборке выберите «Без фильтра, только при доступной модели TWAP». Данные поступают по архивной отметке получения. В двух альтернативных сценариях доставка за 200 мс задана условно. Это не измерение платной подписки.</p>
<p>Для проверки использованы 256 192 отчёта за 17–19 ноября, 86 399 отчётов 9 декабря и августовская история. В 2 707 случаях из 2 707 с доступными обеими границами знак TWAP совпал с исходом рынка. Это проверка источника расчёта, а не прогноза.</p>
<p><a href="https://docs.polymarket.com/concepts/order-lifecycle">Задержка заявок</a> · <a href="https://docs.polymarket.com/trading/fees">Комиссии</a> · <a href="https://docs.polymarket.com/concepts/resolution">Расчёт рынков</a></p>
<script>const rows=${JSON.stringify(records)};const [a,b,c,d,body]=['a','b','c','d','data'].map(x=>document.getElementById(x));
function draw(){const f=rows.filter(x=>x[0]===a.value&&x[1]===b.value),old=c.value;c.replaceChildren(...Array.from(new Set(f.map(x=>x[2])),s=>new Option(s,s)));if(f.some(x=>x[2]===old))c.value=old;
body.innerHTML=f.filter(x=>x[2]===c.value&&(d.checked||[0,50,100,150,175,250,500,750].includes(x[3]))).map(x=>'<tr class="'+(x[3]===175?'focus':'')+'">'+x.slice(3).map((v,i)=>'<td class="'+(i===5?(v<0?'neg':'pos'):'')+'">'+(v==null?'—':i>=5?v.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):v)+'</td>').join('')+'</tr>').join('')}
for(const item of [a,b,c,d])item.onchange=draw;draw()</script></html>`;
fs.writeFileSync('outputs/BTC-latency.html',html.replace('Позиции held to settlement.','Все позиции удерживаются до расчёта.'));
console.log(records.length);

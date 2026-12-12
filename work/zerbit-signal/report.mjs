import fs from 'node:fs/promises';
import path from 'node:path';

const root=path.resolve('work/zerbit-signal');
const load=async file=>JSON.parse(await fs.readFile(path.join(root,file),'utf8'));
const result={};
for(const p of ['train','test','fullbook-spot','fullbook-oracle'])result[p]=await load(`backtest-${p}.json`);
const research={};
for(const p of ['train','test','oracle'])research[p]=await load(`research-${p}.json`);
const manifest=await load('books-manifest.json');
const archiveErrors=await load('books-errors.json');
const audit={
  publicData:{
    venue:'Polymarket CLOB and Gamma',
    wallet:'https://polymarket.com/@zerbit0x',
    archivedBooks:`https://github.com/Szarbon/mogbot-clob-data/tree/${manifest.commit}`,
    chainlinkAndDetailedBooks:'https://github.com/Ligengxin96/polymarket-data-samples/releases/tag/samples-2026-12-09',
    spot:'https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/',
    fees:'https://docs.polymarket.com/trading/fees',
    venueFeed:'https://docs.polymarket.com/api-reference/wss/market',
  },
  archive:{missingDownloads:archiveErrors.length,windows:Object.fromEntries(Object.entries(manifest.days).map(([k,v])=>[k,v.length]))},
  research,backtests:result,
};

const eur=x=>(x<0?'−':'')+'$'+Math.abs(x).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2});
const first=r=>r.strategies.find(x=>x.id==='cheap-bounce-15-v1');
const m=r=>r.strategies.find(x=>x.id==='cheap-bounce-with-passive');
const lines=[
  'Zerbit0x. Выбор стороны, исторический тест и виртуальная торговля',
  '', 'История кошелька и датировка',
  '',
  'Я сопоставил публичные исполнения кошелька с котировками Polymarket до исполнения. Для многодневной выборки снимок CLOB и доступные цены BTC брались не позднее чем за 3 секунды до метки блока. Метка блока может отличаться от момента отправки заявки. В записи 9 декабря, где совпал хеш транзакции, я использовал снимок до соответствующего принта CLOB. В этот день также проверил реальный 60-секундный Chainlink TWAP и доступные цены Chainlink.',
  'На 9 декабря 144 из 144 крупных taker-покупок с различимыми котировками выбрали более дешёвый контракт. В 144 из 145 крупных покупок с Chainlink-данными сторона шла против текущего положения BTC относительно начального TWAP60. Из 146 сопоставленных maker-исполнений 145 пришлись на более дешёвую сторону. Это описывает исполнения. Сторона и время отменённых и неисполненных заявок остаются неизвестными.',
  'Для $5 более дешёвую сторону выбрали в 372 из 457 сопоставленных сделок отложенного периода по MogBot, и в 146 из 197 9 декабря по Outcometick. Чистое выравнивание уже купленных долей совпало с 283 из 635 и 80 из 191 соответственно. Короткий импульс сам по себе объясняет мало.',
  'На полной записи 9 декабря первое появление исполнимой цены до 46¢ после 10-й секунды было на медианные 68.8 секунды раньше покупки zerbit0x. Направление при первом касании совпало в 110 из 145 таких окон. Значит сторона почти всегда известна около самой покупки, а нужный момент из одной цены 46¢ не следует.',
  '', 'Самостоятельный исторический тест', '',
  'Фиксированная гипотеза cheap-bounce-15-v1. В начале бот выбирает сторону противоположно движению BTC от начала окна, только если короткое движение за 15 секунд в эту сторону достигло 0.5 б.п. и книга допускает покупку 50 долей до 46¢. С 2:30 он ищет более дешёвую сторону с коротким движением в её пользу, покупает на $5 до комиссии, ждёт 15 секунд между исполнениями и делает до четырёх докупок. Это параметры экспериментальной модели, внутренние параметры zerbit0x неизвестны.',
  'Сигнал рассчитывался по публичным данным текущего момента. Для покупки по уровням книги использовалась задержка 750 мс из условия сценария и проверка предельной цены на момент гипотетического поступления ордера. Добавочный стресс-сценарий использует 2 секунды. Для выплат используется официальный исход, а баланс стартует с $4 114 в каждом сценарии. Просадка считается по рассчитанным рынкам.',
  `• 23 ноября — 2 декабря UTC, выборка для формулировки гипотез. ${result.train.coverage.archivedMarkets} архивных окон, результат модели ${eur(first(result.train).pnl)}.`,
  `• 3–8 декабря UTC, отложенная выборка. ${result.test.coverage.archivedMarkets} архивных окон, из них ${result.test.coverage.availableEarly} с доступным стаканом в ранней фазе. ${first(result.test).fills} модельных исполнений, PnL ${eur(first(result.test).pnl)}, итог ${eur(first(result.test).endCash)}, просадка ${eur(first(result.test).drawdown)}.`,
  `• 9 декабря UTC, более полная запись ${result['fullbook-spot'].coverage.archivedMarkets} окон. Та же модель с Binance ${eur(first(result['fullbook-spot']).pnl)}. Вариант с консервативной симуляцией виртуального maker на официальных SELL-принтах ${eur(m(result['fullbook-spot']).pnl)}. С точным Chainlink и включённым maker ${eur(m(result['fullbook-oracle']).pnl)}.`,
  'На MogBot не моделировались исполнения maker, поскольку в снимках нет полной ленты сделок. В проверке 9 декабря виртуальная покупка maker возможна только при агрессивной продаже ниже нашей цены. Исполнение по принту не доказывает конкретное место заявки в реальной очереди. Непрерывная история стакана между снимками неизвестна. Binance использовался как независимый сигнал движения, расчёт контрактов производился по Polymarket.',
  '', 'Бумажный запуск', '',
  'На сервере weather-ботов развернут отдельный сервис zerbit-paper.service. Его виртуальный кошелёк создаётся с $4 114, сохраняется между перезапусками и перестаёт открывать новые позиции через 14 суток после старта. Уже открытые позиции затем дожидаются расчёта. Начальная версия стратегии соответствует тесту с maker и сигналом Binance. Живой стакан читается из публичного CLOB Polymarket по WebSocket с резервным запросом публичного L2 REST, оба источника логируются в сделках. Исход приходит из Data API Polymarket. Биржевые ключи и отправка ордеров отсутствуют в программе.',
  'Сводка с балансом, PnL, количеством открытых и рассчитанных рынков, просадкой и свежестью данных: /var/lib/zerbit-paper/status.json. Журнал: /var/lib/zerbit-paper/journal.jsonl. Сервис: systemctl status zerbit-paper.',
  '', 'Источники', '',...Object.values(audit.publicData),
];
await fs.writeFile('outputs/zerbit0x-signal-and-paper-test.txt',lines.join('\n')+'\n');
await fs.writeFile('outputs/zerbit0x-signal-results.json',JSON.stringify(audit,null,2)+'\n');
console.log('Verified reports for',Object.keys(result).join(', '),'and side hypotheses',Object.keys(research).join(', '));

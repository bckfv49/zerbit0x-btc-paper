import fs from 'node:fs';
import assert from 'node:assert/strict';
import {findings} from './findings.mjs';

const root='work/github-audit';
function read(name) {return JSON.parse(fs.readFileSync(`${root}/${name}.json`,'utf8'));}
const inventory=read('inventory');
const matches=read('site-match');
const scans=read('scans');
const assets=read('artifacts');
const api=read('search-api');

assert.equal(inventory.length,54);
assert.equal(findings.length,inventory.length);
assert.equal(new Set(findings.map(f=>f[0])).size,inventory.length);
assert.equal(matches.siteCount,54);
assert.equal(matches.apiCount,54);
assert.equal(matches.apiOnly.length+matches.webOnly.length,0);
assert.equal(api.incomplete_results,false);
assert.equal(inventory.filter(x=>x.commit).length,53);
assert.equal(inventory.filter(x=>x.stars>0).length,26);
assert.equal(inventory.filter(x=>x.status==='empty').length,1);
assert.equal(assets.filter(x=>x.format==='read_error').length,0);

const search='https://github.com/search?q=polymarket+bitcoin+trading+bot&type=repositories';
const sources={search, githubApi:'https://api.github.com/search/repositories?q=polymarket+bitcoin+trading+bot&per_page=100',
  marketA:'https://gamma-api.polymarket.com/events/slug/btc-updown-5m-1796923500',
  marketB:'https://gamma-api.polymarket.com/events/slug/btc-updown-5m-1796677500',
  polybolt:'https://docs.polymarket.com/migrate/rtds-to-polybolt',
  assetIds:'https://docs.polymarket.com/migrate/polymarket-v2/sdk-integrations',
  historical:'https://docs.polymarket.com/migrate/data-api-v1-to-v2',
  orders:'https://docs.polymarket.com/trading/place-orders', fees:'https://docs.polymarket.com/trading/fees'};

const repos=findings.map(([name,verdict,note,...paths])=>{
  const {files,...repo}=inventory.find(x=>x.name===name);
  const staticScan=new Map(scans.find(x=>x.name===name).files.map(x=>[x.path,x]));
  const binaryScan=new Map(assets.filter(x=>x.repo===name).map(x=>[x.path,x]));
  const sourceFiles=paths.map(p=>{
    assert(files.some(f=>f.path===p),`${name} ${p}`);
    return {path:p,url:`https://github.com/${name}/blob/${repo.commit}/${p.split('/').map(encodeURIComponent).join('/')}`};
  });
  const records=files.map(file=>{
    if(file.read==='text') {
      const {lineHits,lfs}=staticScan.get(file.path);
      return {...file,inspection:'text_signature_review',lfsPointer:lfs||undefined,signalLineCounts:Object.fromEntries(Object.entries(lineHits).map(([k,v])=>[k,v.count]))};
    }
    const raw=binaryScan.get(file.path);
    assert(raw,`missing inspection result ${name} ${file.path}`);
    const {repo:unusedRepo,path:unusedPath,oid:unusedOid,size:unusedSize,...artifact}=raw;
    return {...file,inspection:'static_format_or_structure_review',artifact};
  });
  return {...repo,verdict,note,sourceFiles,files:records};
});

const all=repos.flatMap(r=>r.files);
const text=all.filter(f=>f.read==='text');
assert.equal(all.length,4173);
assert.equal(text.length,3747);
assert.equal(all.length-text.length,426);
const unique=new Set(all.map(f=>f.oid)).size;
const archiveStats=assets.filter(f=>f.format==='ZIP');
assert.equal(archiveStats.length,5);
assert(archiveStats.every(f=>f.entries.some(e=>e.format==='Windows PE/DOS header')));
const limits='Просмотрены публичные версии веток по умолчанию по состоянию на 10 декабря 2026 года. Для каждого файла записаны путь и Git-хеш. Текст прошёл автоматический анализ, ключевые модули каждого проекта проверены по исходникам, для прочих форматов записаны признаки структуры. Сторонние программы и тесты не запускались. Не проверялись все прошлые коммиты, внешние раздачи, содержимое внешних зависимостей и фактическая производительность в live.';
const conclusions=[
  'Сигнал. Raybeneth проверяет официальный Price to Beat и применимость 60-секундного Chainlink TWAP. Binance, Coinbase или OKX могут быть признаками модели. Официальный исход берётся от Polymarket после расчёта.',
  'Заявка на 46¢. Для maker-модели нужны размер очереди перед заявкой, реальные рыночные сделки, частичное исполнение, задержка и отмена. FrancoPetta и DeanTerrizzi дают хорошие примеры. Исторический touch цены сам по себе исполнения не подтверждает. DeanTerrizzi работает с Polymarket US, его правила рынка и комиссии не переносим.',
  'Покупка из стакана. GeorgeFu77 моделирует объём по уровням книги и использует задержки разных источников. Учитываем средневзвешенную цену, фактическое количество и комиссию. Мнимые результаты без задержки проверяем по одному и тому же временному набору с задержкой.',
  'Инфраструктура. У yyq7903 полезны сборщик и проверка целостности снимков. У masterputra169 и nikopalspro полезны обработка смены окна, восстановление состояния и сверка исполнений. Для новой интеграции сверяем официальный идентификатор актива, Data API v2 и PolyBolt. Для Chainlink через PolyBolt документация требует авторизацию и ключ провайдера.',
  'Контроль. antoharemiz-design и vatupelage публикуют отрицательные результаты тестов. Сравнить 46¢ отдельно, taker отдельно и гибрид. Зафиксировать критерий входа заранее, проверить на последующей выборке, учесть задержку, минимальный объём, фактическую комиссию, долю заполнения и просадку. Сценарий «ничего не делать» показывает, оправдывает ли торговля риск.',
  'Риск второй ноги. После двух покупок возможная выплата равна меньшему числу Up/Down долей при выплате $1 на победившую долю. Сравниваем её с суммарной фактической себестоимостью с комиссиями. До подтверждения второй покупки учитываем риск первой. Неоднозначный статус ордера сначала сверяется с журналом биржи.',
];

const rows=[
  'Аудит поиска GitHub. Polymarket Bitcoin Trading Bot',
  '10 декабря 2026 года', '',
  `Все 54 результата. 53 непустых снимка, 1 пустой репозиторий. 26 проектов со звёздами. ${all.length} файлов с учётом одинаковых копий, ${unique} уникальных Git-объектов. Из них ${text.length} файлов доступны в UTF-8 и прошли поиск по содержимому. Для ${assets.length} других файлов проверены тип, структура или метаданные.`,
  limits,'',
  'Что стоит взять в разработку','',
  ...conclusions.flatMap(s=>['• '+s,'']),
  'Что удалось проверить независимо','',
  '• В двух проверенных декабрьских рынках исход сравнивает Chainlink BTC/USD TWAP за 60 секунд в начале и конце окна. Up выигрывает при равенстве. Минимальный размер 5 долей, то есть $2.30 по 46¢. Шаг цены в двух примерах различается. Комиссия taker использует feeRate=0.05 в нелинейной формуле Polymarket, maker не платит. Размер и параметры комиссии запрашиваются для конкретного рынка.',
  sources.marketA,sources.marketB,sources.fees,'',
  '• У пары mistkail-bots и JREREEE общий файл dense-feeds.jsonl. Независимый разбор подтвердил 161 595 корректных JSONL-записей, приблизительно 18 минут 20 секунд, 5 окон 4 июня 2026 (08:39:02–08:57:22 UTC). Записаны лучшие цены обеих сторон, но по этой короткой выборке доходность оценивать нельзя. С ноябрьско-декабрьской историей zerbit0x эти окна не пересекаются.',
  '• По имени zerbit0x и полному адресу кошелька совпадений в просмотренном открытом тексте нет. В общем README ботов mistkail-bots/JREREEE описана попытка повторить другой кошелёк.',
  '• В пяти отслеживаемых ZIP четырёх репозиториев обнаружены Windows-исполняемые файлы. Наличие PE-файла не доказывает вредоносность. Исходники и предлагаемые сборки отдельно не сопоставлены. Архивы не являются источником кода для нашего бота.','',
  'Актуальные точки интеграции','',sources.polybolt,sources.assetIds,sources.historical,sources.orders,'',
  'Разбор всех репозиториев по звёздам GitHub','',
];
for(const r of repos) {
  assert(r.commit||r.status==='empty');
  rows.push(`${r.name} · ★ ${r.stars} · ${r.files.length} файлов · ${r.license??'SPDX отсутствует в GitHub API'}`);
  rows.push(`${r.verdict}. ${r.note}`);
  rows.push(`https://github.com/${r.name}${r.commit?'/tree/'+r.commit:''}`);
  for(const f of r.sourceFiles) rows.push(`  ${f.url}`);
  rows.push('');
}
rows.push('Проверка границ выдачи','',sources.search,sources.githubApi);
fs.writeFileSync('outputs/polymarket-github-audit.txt',rows.join('\n')+'\n');
fs.writeFileSync('outputs/polymarket-github-files.json',JSON.stringify({reviewDate:'2026-12-10',limits,sources,
  coverage:{repositories:repos.length,pinned:53,starred:26,files:all.length,textFiles:text.length,otherFiles:assets.length,uniqueGitObjects:unique},repos},null,2)+'\n');
console.log(`Verified ${repos.length} repository cards, ${all.length} file records, ${repos.reduce((sum,r)=>sum+r.sourceFiles.length,0)} pinned source links.`);

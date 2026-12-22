// Offline only. All requests are intercepted on a reserved test host.
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const html=fs.readFileSync(__dirname+'/../opt/pulse-dashboard/index.html','utf8')
const t=1797865200,now=t+7200
const paper=(points,extra={})=>({executionClass:'paper',time:now*1000,started:(t-900)*1000,
 attempts:points.length,pending:0,open:0,readyPercent:0,gaps:[],points,...extra})
const quality=mark=>({from:t*1000,marks:{5:{mark,n:4},15:{mark:null,n:0},30:{mark:0,n:1}}})
const accounts={
 'Replica':paper([[t-300,10,1],[t,-17,1],[t+300,99,1],[t+600,13,1],[t+3900,-3,1]],
  {quality:quality(-2),gaps:[[t+900,t+1200,'пауза']],attempts:12,beforeOrder:{entry_price:3},
   unfilledReasons:{watermark_late:2,cap_or_depth:1,'<script>':1},sharedBookChecks:13}),
 'Replica Fast':paper([[t+600,-5,1]],{quality:quality(0)}),
 'V3 + Gravia':paper([[t+600,-20,1]],{quality:quality(1.5)}),
 'V3 Fast':paper([[t+600,40,1]],{time:(now-120)*1000}),
 'five|A1 Fav':paper([]),
 'five|S1 Late':paper([]),
 'legacy|Отмена по дисбалансу':paper([]),
 'traders|mo-money':paper([[t+600,100,1]],{id:'mo',periods:[300,86400]}),
 'wallet':paper([[t+600,9000,1]],{executionClass:'reference',external:true,coveredFrom:t,coveredTo:now}),
 'risk|Replica':paper([[t+600,9000,1]],{executionClass:'comparison'}),
 'mix|60 с + 10¢':paper([[t+600,9000,1]],{archived:true})}
const payload={now,executionVersion:{since:t+1,version:'<test>'},accounts}
;(async()=>{
 const browser=await chromium.launch({channel:process.env.PULSE_BROWSER||'chrome',headless:true})
 try{
 for(const width of [1440,390,320]){
  const page=await browser.newPage({viewport:{width,height:900},timezoneId:'America/New_York'})
  const errors=[]
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>{errors.push(e);console.error(e)})
  page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.error(m.text())}})
  await page.route('**/*',r=>r.abort())
  await page.route('http://pulse.test/**',r=>r.request().url().endsWith('/data')?r.fulfill({json:payload}):r.fulfill({body:html,contentType:'text/html'}))
  await page.goto('http://pulse.test/')
  await page.waitForSelector('#overview:not([hidden])')
  await page.evaluate(()=>document.fonts.ready)
  const totals=()=>page.locator('#overviewTotals').innerText()
  const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const row=page.locator('tbody tr[data-model="Replica · Основные"]')
  const count=()=>page.locator('tbody tr:visible').count()
  const chosen=()=>page.locator('tbody tr.picked').count()
  assert.equal(await count(),8)
  const s=await totals()
  assert.match(s,/Активных счетов · 8/)
  assert.match(s,/С расчётами · 3/)
  assert.match(s,/В плюсе · 1/)
  assert.match(s,/В минусе · 2/)
  assert.match(s,/Медиана · [−-]5,00/)
  assert.match(s,/Устарели · 1/)
  assert.equal(await page.locator('#rankTop').getAttribute('aria-pressed'),'false')
  assert.equal(await page.locator('tbody tr').first().getAttribute('data-model'),'V3 + Gravia · Основные')
  assert.match(await page.locator('#revision').innerText(),/МСК/)
  const hhmmss=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Europe/Moscow'}).format((t+1)*1000)
  assert.ok((await page.locator('#revision').innerText()).includes(hhmmss))
  assert.equal(await page.locator('#revision test').count(),0)
  assert.ok(await page.locator('#signalGroups button').evaluateAll(nodes=>nodes.every(el=>el.clientWidth>=el.scrollWidth)))
  assert.doesNotMatch(await page.locator('#main').innerText(),/NaN|undefined/)
  assert.deepEqual(await page.evaluate(()=>{const a=rows.find(r=>r.account.sourceKey==='Replica');return [a.vals[1],a.vals[2],a.vals[3],a.vals[4],a.vals[12],a.gaps.length]}),[10,3,2,4216,17,1])
  await checkWidth()
  if(process.env.PULSE_UI_SHOTS)await page.screenshot({path:process.env.PULSE_UI_SHOTS+'/dashboard-'+width+'.png',fullPage:true})
  await row.locator('.detailsBtn').click()
  const details=await page.locator('#fields').innerText()
  assert.match(details,/Подтверждение пришло поздно\s*2/)
  assert.match(details,/Цена на входе\s*3/)
  assert.match(details,/Лимитки через 5 с, ¢\s*[-−]2,00¢/)
  assert.equal(await page.locator('#fields script').count(),0)
  await page.locator('#closeDetail').click()
  if(width>1260)await page.locator('th[data-column="9"]').click()
  else await page.locator('#sortField').selectOption('9/1')
  assert.match(await page.locator('tbody tr').first().innerText(),/Replica/)
  assert.equal(await page.evaluate(()=>rows[0].vals[9]),-2)
  assert.equal(await page.evaluate(()=>rows[1].vals[9]),0)
  assert.equal(await page.evaluate(()=>rows.at(-1).vals[9]),null)
  assert.equal(await page.evaluate(()=>rows.find(r=>r.account.sourceKey==='Replica').vals[16]),2)
  assert.equal(await page.evaluate(()=>rows.find(r=>r.account.sourceKey==='Replica Fast').vals[16]),null)
  await page.locator('#find').fill('replica')
  assert.equal(await count(),2)
  await page.locator('#find').fill('')
  await page.locator('#signalGroups [data-family="0"]').click()
  assert.equal(await count(),3)
  assert.equal(await chosen(),1)
  await page.locator('#signalGroups [data-family="0"]').click()
  assert.equal(await count(),8)
  await page.locator('#rankTop').click()
  assert.equal(await page.locator('#rankTop').getAttribute('aria-pressed'),'true')
  await row.locator('td').first().click()
  assert.equal(await page.locator('#rankTop').getAttribute('aria-pressed'),'false')
  await page.locator('#ranges [data-h="1"]').click()
  assert.match(await totals(),/В минусе · 1/)
  await page.locator('#ranges [data-h="0"]').click()
  await page.locator('#revisionRange').selectOption('old')
  assert.equal(await page.evaluate(()=>rows.find(r=>r.account.sourceKey==='Replica').vals[1]),-7)
  await page.locator('#revisionRange').selectOption('both')
  assert.equal(await page.evaluate(()=>rows.find(r=>r.account.sourceKey==='Replica').vals[1]),102)
  await page.locator('#revisionRange').selectOption('new')
  await page.locator('#group').selectOption('')
  await page.locator('#metrics button[data-metric="1"]').click()
  assert.equal(await page.locator('#metrics button[data-metric="1"]').getAttribute('aria-pressed'),'true')
  assert.ok(await page.locator('#overview').isHidden())
  if(width<1040)await page.locator('#menu').click()
  await page.locator('#positiveTab').click()
  await page.waitForSelector('body[data-view=positive]')
  assert.equal(await count(),1)
  assert.match(await totals(),/В минусе · 2/)
  await page.locator('#ranges [data-h="1"]').click()
  assert.equal(await count(),0)
  assert.ok(await page.locator('#emptyChart').isVisible())
  await page.locator('#ranges [data-h="0"]').click()
  assert.equal(await count(),1)
  await checkWidth()
  await page.evaluate(()=>{data.executionVersion=null;data.accounts.Replica.points=[[data.now-300,0,1]];render()})
  assert.match(await totals(),/В нуле · 1/)
  assert.ok(await page.locator('#revision').isHidden())
  await page.evaluate(()=>{
    location.hash='models'
    document.querySelector('#group').value='all|'
    data.accounts['ab|Replica · Контроль']={...data.accounts.Replica,id:'rep',periods:[300],delay:175,
      rule:{id:'rep',kind:'core',delay:175},held:0,available:4114,fees:0,blocked:{thin:8},filled:1,miss:0}
    data.executionVersion={invalid:true}
    tab()
  })
  await page.locator('tbody tr[data-model="Replica · Контроль · A/B"] .detailsBtn').click()
  assert.match(await page.locator('#fields').innerText(),/Недостаточный объём\s*8/)
  assert.match(await page.locator('#revision').innerText(),/Нет достоверной даты/)
  await page.locator('#closeDetail').click()
  assert.deepEqual(errors,[])
  console.log('PASS',width,'active accounts, PnL, time, groups, sorting, gaps, controls, version and reasons')
  await page.close()
 }
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1})

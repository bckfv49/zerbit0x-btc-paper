const {chromium}=require('playwright')
const assert=require('node:assert')
const fs=require('node:fs')
const html=fs.readFileSync(__dirname+'/../opt/pulse-dashboard/index.html','utf8')
;(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true})
 try{
 const now=Math.floor(Date.now()/1000),rows=[]
 for(let i=2160;i>=0;i--){
  if(i>=1234&&i<1460)continue
  rows.push([now-10*i,3+Math.random()**10*24,55+Math.random()**12*60,10+Math.random()**12*40,185,3.8,0,1.1,1500,10,1501,107])
 }
 rows[rows.length-1]=[now,0,-12.5,124.4,110.3,1.23,0,12.21,200,10,500,700]
 const lag={v:1,step:10,rows,spikes:[[now-4000,'exchange',null,1100,230,[]],[now-125,'mixed',1501,1401,300,[['pulse-huge-test.service',55.5],['<i>foo</i>',24],['pulse-live-bot-service-v8',14]]]]}
 const page=await browser.newPage()
 await page.route('**/*',r=>r.abort())
 const errors=[]
 page.on('pageerror',e=>{errors.push(e);console.log(String(e))})
 page.on('console',m=>{if(m.type()==='error')console.log(m.text())})
 await page.route('http://pulse.test/**',r=>r.request().url().endsWith('/data')?r.fulfill({json:{now,accounts:{},lag}}):r.fulfill({contentType:'text/html',body:html}))
 await page.goto('http://pulse.test/')
 await page.waitForSelector('#lag:not([hidden])',{timeout:2500})
 await page.evaluate(()=>document.fonts.ready)
 await page.locator('#lagJournal>summary').click()
 for(const width of [1440,390,320]){
  await page.setViewportSize({width,height:900})
  await page.waitForTimeout(100)
  console.log(width,await page.locator('#lag').evaluate(e=>[e.clientWidth,e.scrollWidth,e.clientHeight]))
  await page.locator('#lagCanvas').focus()
  await page.keyboard.press('End')
  assert.match(await page.locator('#lagTip').innerText(),/12,5 мс/)
  await page.keyboard.press('Escape')
 }
 await page.locator('#ranges [data-h="1"]').click()
 assert.equal(await page.locator('#lagCount').textContent(),'1')
 assert.equal(await page.locator('#lagRange').textContent(),'1 ч')
 await page.locator('#lag summary').first().click()
 assert(!await page.locator('#lagCanvas').isVisible())
 await page.locator('#lag summary').first().click()
 await page.locator('#ranges [data-h="168"]').click()
 assert.equal(await page.locator('#lagRange').textContent(),'7 д')
 await page.evaluate(()=>{
  const t=data.now-40000
  updateLag({...data.lag,truncated:true,
   rows:[[t,22,25,300,99.9,12.1,10,0,500,300,1001,99],...data.lag.rows],
   spikes:[[t-130,'local',1001,98,57,[],23.4,2.1,0.3,10],...data.lag.spikes]})
 })
 assert(await page.locator('#lagTruncated').isVisible())
 const oldest=await page.locator('#lagEvents article').last().innerText()
 assert.match(oldest,/23,4%/)
 assert.doesNotMatch(oldest,/99,9%/)
 await page.evaluate(()=>updateLag({...data.lag,rows:data.lag.rows.slice(0,-100)}))
 assert.equal(await page.locator('#lagStatus').innerText(),'Устарело')
 await page.evaluate(()=>updateLag({v:1,step:10,rows:[],spikes:[]}))
 await page.waitForTimeout(100)
 assert(!await page.locator('#lagEmpty').isVisible())
 assert.equal(await page.locator('#lagStatus').innerText(),'Устарело')
 await page.evaluate(()=>updateLag(undefined))
 assert(await page.locator('#lag').isVisible())
 assert(!errors.length)
 console.log('ok')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})

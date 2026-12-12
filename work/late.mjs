import fs from 'node:fs'
const end=1797108300,start=end-30*86400
let a=JSON.parse(fs.readFileSync('work/month-activity.json')).filter(x=>x.timestamp<=1796923843)
async function get(path){for(let i=0;i<5;i++){try{let r=await fetch('https://data-api.polymarket.com/v2/'+path);if(r.ok)return await r.json()}catch{}}throw Error(path)}
let cursor=''
do{let r=await get('activity?user=0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe&start=1796923844&end='+(end-1)+'&type=TRADE&limit=500'+(cursor?'&cursor='+encodeURIComponent(cursor):''));a.push(...r.data);cursor=r.pagination.next_cursor}while(cursor)
a=a.filter(x=>x.side==="BUY"&&x.timestamp>=start&&x.slug.startsWith('btc-updown-5m-')).sort((a,b)=>a.timestamp-b.timestamp)
let p=new Map(JSON.parse(fs.readFileSync('work/month-resolutions.json')).map(x=>[x.condition_id,x.payouts]))
let ids=[...new Set(a.filter(x=>x.price<=.0500001&&!p.has(x.condition_id)).map(x=>x.condition_id))]
for(let i=0;i<ids.length;i+=20)for(let x of (await get('resolutions?condition='+ids.slice(i,i+20).join(','))).data)if(x.status==='resolved')p.set(x.condition_id,x.payouts)
console.log(a.length,a.filter(x=>x.side!=='BUY').length,ids.length,a.at(-1).timestamp)
fs.writeFileSync('work/late.json',JSON.stringify(a.map(x=>[+x.slug.split('-').at(-1),x.timestamp,x.outcome_index,x.price,x.size,x.usdc_size,p.get(x.condition_id)?.[x.outcome_index],x.transaction_hash])))


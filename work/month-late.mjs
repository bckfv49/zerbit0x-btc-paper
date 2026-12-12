import fs from 'node:fs'
let a=JSON.parse(fs.readFileSync('work/latecheck.json')),b=JSON.parse(fs.readFileSync('work/zerbit-signal/markets.json')),map=new Map(b.map(x=>[x.start,x.winner]))
let todo=[...new Set(a.filter(x=>x[6]==null&&!map.has(x[0])).map(x=>x[0]))]
for(let i=0;i<todo.length;i+=18){
let u=new URL('https://gamma-api.polymarket.com/events?limit=20')
for(let w of todo.slice(i,i+18))u.searchParams.append('slug','btc-updown-5m-'+w)
for(let e of await (await fetch(u)).json()){
let m=e.markets[0];if(m.closed&&JSON.parse(m.outcomePrices).map(Number).includes(1))map.set(+e.slug.split('-').at(-1),JSON.parse(m.outcomePrices).map(Number).indexOf(1))
}}
for(let all of [true,false]){
let total=0,l=0,n=0
for(let [w,t,s,p,q,c,v] of a){
if(!all&&(w<1796947200||!b.some(x=>x.start===w)))continue
if(v==null&&!map.has(w))throw Error(String(w))
let pnl=(v==null?(map.get(w)===s?1:0):v/1e6)*q-c
total+=pnl;if(p>=.01&&p<=.05&&t>=w+240&&t<w+300){l+=pnl;n++}
}
console.log(all,total,l,n,total-l)
}

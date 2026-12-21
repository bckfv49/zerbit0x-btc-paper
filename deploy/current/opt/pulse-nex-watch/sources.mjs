export function connect(url,onopen,onpacket,ondrop,keep,limit=25000){
 let ws,again,timer,closed=false,retries=0
 const stats={opens:0,packets:0,errors:0,drops:0,last:0}
 function start(){
  if(closed)return
  const w=ws=new WebSocket(url),first=Date.now()
  let prev=first
  function fail(reason){
   if(ws!==w)return
   ws=null;clearInterval(timer);stats.drops++;stats.reason=reason
   try{w.close()}catch{}
   ondrop(reason)
   if(closed)return
   if(prev-first>20000)retries=0
   again=setTimeout(start,Math.min(30000,650*2**Math.min(6,retries++))+Math.random()*500)
  }
  timer=setInterval(()=>{
   if(Date.now()-prev>limit||w.readyState===0&&Date.now()-first>12000)return fail('silent')
   if(w.readyState===1&&keep)keep(w)
  },5000)
  w.onclose=()=>fail('closed')
  w.onerror=()=>fail('socket_error')
  w.onopen=()=>{if(ws===w){stats.opens++;onopen(w)}}
  w.onmessage=event=>{
   if(ws!==w)return
   const rx=Date.now()
   stats.last=prev=rx;stats.packets++
   try{onpacket(event.data,rx)}
   catch(e){stats.errors++;fail((e.message||'parse').slice(0,40))}
  }
 }
 start()
 return {stats,close(){closed=true;clearTimeout(again);clearInterval(timer);const w=ws;ws=null;try{w?.close()}catch{}}}
}
export function sources(sink,spots,candle){
 const all={}
 function add(name,url,sub,extract,keep){
  const stats={data:0,lastMarket:0}
  const link=connect(url,w=>{if(sub)w.send(JSON.stringify(sub))},(txt,rx)=>{
    const x=JSON.parse(txt),a=extract(x.data&&x.stream?x.data:x,rx)
    if(a?.length){stats.data++;stats.lastMarket=rx}
    sink.message([name,rx,a??null])
   },why=>sink.message(['disconnect',Date.now(),name,why]),keep)
  all[name]={link,stats}
 }
 add('spot','wss://stream.binance.com:443/stream?streams=btcusdt@aggTrade/ethusdt@aggTrade/btcusdt@kline_1s/ethusdt@kline_1s',null,(x,rx)=>{
  if(!['BTCUSDT','ETHUSDT'].includes(x.s))return
  const sym=x.s.slice(0,3).toLowerCase(),s=spots[sym]
  if(x.e==='aggTrade'){
   s.tick(rx,+x.p,+x.T);return [x.T,sym,+x.p,+x.q,x.m,x.a]
  }
  if(x.k){
   const t=x.k.T+1
   if(x.k.x&&s.candle(t,+x.k.c,rx))candle(sym,t,rx,s)
   return [x.E,sym,'k',t,+x.k.c,x.k.x]
  }
 })
 add('futures','wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade/ethusdt@aggTrade',null,
  x=>x.e==='aggTrade'?[x.T,x.s,+x.p,+x.q,x.m,x.a]:null)
 add('bybit','wss://stream.bybit.com/v5/public/linear',{op:'subscribe',args:['publicTrade.BTCUSDT','publicTrade.ETHUSDT']},
  x=>x.topic?.startsWith('publicTrade.')?x.data.map(t=>[t.T,t.s,+t.p,+t.v,t.S]):null,w=>w.send('{"op":"ping"}'))
 add('deribit100','wss://www.deribit.com/ws/api/v2',{jsonrpc:'2.0',id:1,method:'public/subscribe',params:{channels:['trades.BTC-PERPETUAL.100ms','trades.ETH-PERPETUAL.100ms']}},
  x=>x.params?.data?.map(t=>[t.timestamp,t.instrument_name,t.price,t.amount,t.direction]),w=>w.send('{"jsonrpc":"2.0","id":2,"method":"public/test","params":{}}'))
 add('coinbase','wss://ws-feed.exchange.coinbase.com',{type:'subscribe',channels:['ticker','heartbeat'],product_ids:['BTC-USD','ETH-USD']},
  x=>x.type==='ticker'?[Date.parse(x.time),x.product_id,+x.price,+x.last_size,x.side,x.sequence]:null)
 return all
}

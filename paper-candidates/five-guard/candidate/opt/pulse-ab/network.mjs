import https from 'node:https'
import net from 'node:net'
function summary(xs){
 const s=[...xs].sort((a,b)=>a-b),n=s.length
 const med=n?((s[(n-1)>>1]+s[n>>1])/2):null
 return n?{n,med:+med.toFixed(2),p95:+s[Math.ceil(.95*n)-1].toFixed(2)}:null
}
// No authenticated endpoints. DNS is excluded from TCP timing. Reuse an open TLS session for /time.
export function network(base){
 const tcp=[],http=[],host='clob.polymarket.com'
 const agent=new https.Agent({keepAlive:true,maxSockets:1,timeout:6500})
 const from=Date.now()
 let count=0,errors=0,last=0
 const store=(a,n)=>{a.push(n);if(a.length>300)a.shift()}
 function ping(){
  if(count++%4===0){
   const s=net.createConnection({host,port:443,family:4})
   let start
   s.once('lookup',err=>{if(!err)start=performance.now()})
   s.setTimeout(3000,()=>s.destroy())
   s.once('connect',()=>{if(start)store(tcp,performance.now()-start);s.end()})
   s.once('error',()=>errors++)
  }
  const t=performance.now()
  const req=https.get({hostname:host,path:'/time',agent,family:4,timeout:2500,headers:{'cache-control':'no-cache'}},res=>{
   let text=''
   res.on('data',v=>{text+=v;if(text.length>100)req.destroy()})
   res.on('error',()=>errors++)
   res.on('end',()=>{
    if(res.statusCode!==200||!Number.isFinite(+text)||Math.abs(Date.now()-1000*Number(text))>6000){errors++;return}
    if(req.reusedSocket){store(http,performance.now()-t);last=Date.now()}
   })
  })
  req.on('timeout',()=>req.destroy());req.on('error',()=>errors++)
 }
 setInterval(ping,3500).unref();ping()
 return ()=>({base,tcp:summary(tcp),http:summary(http),from,last,errors})
}

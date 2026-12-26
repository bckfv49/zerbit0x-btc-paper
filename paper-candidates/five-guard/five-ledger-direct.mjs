// Run: node five-ledger-direct.mjs /absolute/path/to/Pulse-P0-reserve/candidate/opt
const {Ledger}=await import(process.argv[2]+'/pulse-five/ledger.mjs')
const start=1797991200,at=(start+200)*1000
for(const reason of ['off_tick','cap_or_depth','depth_consumed','something_new']){
 const l=new Ledger(':memory:',{paper:true,version:1,start,after:0})
 l.submit('late',{placedStep:.001,start,condition:'0x'+'b'.repeat(64),tokens:['u','d'],rate:.05,at,side:0,order:{dollars:20,maxPrice:.94}})
 l.complete('late',at,{at:at+175,reason}) // no observedAt, no market, no proof; price valid on every grid
 console.log(reason.padEnd(16),l.db.prepare('select state,hold from trades').get(),'available',l.state('late').available)
}

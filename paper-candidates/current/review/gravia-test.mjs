// Exercise the real collector with a fake clock and socket. No real credentials or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'twap-test-'));
try {
  const events=[];
  let now=Date.now(), socket, exit, tick;
  const timers=[];
  Date.now=()=>now;
  globalThis.setInterval=(cb,ms)=>{assert.equal(ms,5000);tick=cb;return cb};
  globalThis.clearInterval=cb=>{if(cb===tick)tick=null};
  globalThis.setTimeout=(cb,ms)=>{timers.push({cb,ms});return {unref(){}}};
  globalThis.WebSocket=class {
    constructor(){socket=this}
    close(){this.onclose({code:1000})}
    sendFrame(row){this.onmessage({data:JSON.stringify(row)})}
  };
  process.env.STATE_DIRECTORY=process.env.CREDENTIALS_DIRECTORY=dir;
  process.env.TRIAL_END_MS=String(now-1);
  process.exit=code=>{exit=code};
  fs.writeFileSync(path.join(dir,'gravia-key'),'not-a-credential');
  await import('../opt/zerbit-paper-filters/gravia-twap-collector.mjs');
  const first=socket;
  const price=()=>socket.sendFrame({type:'price',symbol:'btc/usd_twap_60s',price:'100',observed_at_ms:now-500,received_at_ms:now-100});
  assert.equal(exit,undefined);
  assert.equal(timers.length,0);
  // Cross several former deadlines. Each tick immediately follows a fresh report.
  for(let i=0;i<72;i++){
    now+=3600000;price();tick();
    assert.equal(socket,first);
    assert.equal(timers.length,0);
  }
  now+=50000;
  socket.sendFrame({type:'heartbeat'});
  tick();
  const reconnect=timers.find(t=>t.ms===1000);
  assert.ok(reconnect);
  reconnect.cb();
  assert.notEqual(socket,first);
  timers.find(t=>t.ms===10000).cb();
  assert.equal(exit,undefined);
  price();
  for(const s of fs.readFileSync(path.join(dir,'twap60.jsonl'),'utf8').trim().split('\n'))events.push(JSON.parse(s).event);
  assert.equal(events.filter(x=>x==='price').length,73);
  assert.equal(events.filter(x=>x==='price_timeout').length,1);
  assert.ok(!events.includes('measurement_finished'));
  socket.close=()=>{};
  now+=50000;tick();timers.at(-1).cb();
  assert.equal(exit,1);
  console.log('Gravia: no scheduled stop, fresh reports, idle reconnect and stalled close OK');
} finally {
  for(const file of ['gravia-key','twap60.jsonl'])fs.rmSync(path.join(dir,file),{force:true});
  fs.rmdirSync(dir);
}

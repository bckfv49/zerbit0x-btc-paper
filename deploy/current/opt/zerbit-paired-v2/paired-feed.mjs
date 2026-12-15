import {maxAge} from './paired-core.mjs';
export function candle(buf,k,now){
  if(k?.x!==true||k.i!=='1s'||k.s!=='BTCUSDT')return;
  const t=+k.T+1,c=+k.c;
  if(!Number.isSafeInteger(t)||t%1000!==0||t-1000!==+k.t||!Number.isFinite(c)||c<=0||t>now||t<=buf.at(-1)?.t)return;
  if(t-buf.at(-1)?.t!==1000)buf.length=0;
  buf.push({t,c});if(buf.length>4)buf.shift();
  if(buf.length===4&&now-t<=maxAge)return {t,move:1e4*(c/buf[0].c-1)};
}
export {Books} from './nex-book.mjs';

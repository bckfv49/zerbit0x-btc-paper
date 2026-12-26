// Rolling trade-time returns. A gap requires a fresh lookback.
export class TradeWindow {
  constructor() {
    this.reset();
  }
  reset() {
    this.last = null;
    this.series = [];
    this.head = 0;
    this.cursor = new Map();
  }
  push(x, now) {
    const t=x.T, id=x.t, c=Number(x.p);
    if (x.e!=='trade'||x.s!=='BTCUSDT'||!Number.isSafeInteger(t)||
        !Number.isSafeInteger(id)||!(c>0&&Number.isFinite(c))||t>now+100) return null;
    const last=this.last;
    if(last && id<=last.id) return null;
    const gap=!!last && (id!==last.id+1||t<last.t);
    if(gap) this.reset();
    const tick={t,c,id};
    this.last=tick;
    this.series.push(tick);
    while(this.series[this.head+1]?.t<=t-6000) this.head++;
    if(this.head>4096){
      this.series=this.series.slice(this.head);
      this.head=0;
      this.cursor.clear();
    }
    const closes=Array(7);
    closes[6]=tick;
    for(const n of [1,3,6]){
      let i=Math.max(this.head,this.cursor.get(n)??0);
      while(this.series[i+1]?.t<=t-n*1000)i++;
      this.cursor.set(n,i);
      if(this.series[i].t<=t-n*1000)closes[6-n]=this.series[i];
    }
    return {t,c,id,gap,closes};
  }
}

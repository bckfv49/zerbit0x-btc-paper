export const bankroll=4114;
export const clockStart=10;
export const lateStart=150;
export const endOrders=293;
export const clipShares=50;
export const earlyCap=.46;
export const clipDollars=5;

export function fee(price,shares,rate) {return shares*rate*price*(1-price);}

export function sweep(levels,{shares,dollars,maxPrice=1},rate) {
  let qty=0,gross=0,fees=0;
  for(const [price,available] of levels){
    if(price>maxPrice+1e-8)break;
    const take=Math.min(available,shares==null?(dollars-gross)/price:shares-qty);
    if(take<=0)break;
    qty+=take;
    gross+=take*price;
    fees+=fee(price,take,rate);
    if(shares==null?gross>=dollars-1e-8:qty>=shares-1e-8)break;
  }
  if(shares==null?gross<dollars-1e-7:qty<shares-1e-7)return null;
  return {qty,gross,fee:fees,cost:gross+fees,price:gross/qty};
}

export function normcdf(z){
  if(z<=-8)return 0;
  if(z>=8)return 1;
  const sign=z<0?-1:1,x=Math.abs(z)/Math.SQRT2,k=1/(1+0.3275911*x);
  const erf=1-(((((1.061405429*k-1.453152027)*k)+1.421413741)*k-0.284496736)*k+0.254829592)*k*Math.exp(-x*x);
  return (1+sign*erf)/2;
}

export function reader(provider) {
  const {x,rx,anchor}=provider;
  function value(t,ms){
    // The live feed rotates these arrays in place, moving the first timestamp.
    const i=t-provider.first;
    return i>=0&&i<x.length&&rx[i]<=ms?x[i]:NaN;
  }
  return {
    window(start){
      const explicit=anchor?.get(start);
      let ref=explicit?.value;
      return (ms)=>{
        // The last pre-open one-second candle can arrive just after the boundary.
        // Wait until it is visible; never substitute a post-open price in the anchor.
        if(!anchor&&!Number.isFinite(ref)) {
          let sum=0;
          for(let t=start-60;t<start;t++){
            const v=value(t,ms);
            if(!Number.isFinite(v))return null;
            sum+=v;
          }
          ref=sum/60;
        }
        if(!Number.isFinite(ref)||explicit&&ms<explicit.recv)return null;
        const second=Math.floor(ms/1000);
        let latest=second;
        while(latest>=second-5&&!Number.isFinite(value(latest,ms)))latest--;
        const last=value(latest,ms);
        if(!Number.isFinite(last)||latest<start-2)return null;
        let squares=0,n=0;
        let prev=value(latest-240,ms);
        for(let t=latest-239;t<=latest;t++){
          const v=value(t,ms);
          if(Number.isFinite(v)&&Number.isFinite(prev)){squares+=(v-prev)**2;n++;}
          prev=v;
        }
        if(n<35)return null;
        const sigma=Math.max(last*.000012,Math.sqrt(squares/n));
        const r=start+300-latest;
        if(r<=0)return null;
        let mean=last;
        if(r<60){
          let sum=0;
          for(let t=latest-(60-r)+1;t<=latest;t++){const v=value(t,ms);if(!Number.isFinite(v))return null;sum+=v;}
          mean=(r*last+sum)/60;
        }
        const sd=sigma*Math.sqrt(r>=60?r-40:(r**3)/(3*60**2));
        const p=normcdf((mean-ref)/Math.max(sd,.02));
        return {p,ref,last,moveBps:(last/ref-1)*10000,m15:(last/value(latest-15,ms)-1)*10000,
          m30:(last/value(latest-30,ms)-1)*10000,twapLead:mean-ref};
      };
    }
  };
}

export function cheapSide(book) {
  const a=book[0][3][0][0],b=book[1][3][0][0];
  return a===b?null:a<b?0:1;
}

export function earlySignal(book,features,rate,mode) {
  const choices=book.map(b=>sweep(b[3],{shares:clipShares,maxPrice:earlyCap},rate));
  if(mode==='cheap'){
    const order=choices.map((x,side)=>({x,side})).filter(o=>o.x).sort((a,b)=>a.x.cost-b.x.cost);
    return order[0]?{side:order[0].side,maxPrice:earlyCap}:null;
  }
  if(!features)return null;
  const spot=features.moveBps>=0?0:1;
  if(mode==='bounce'){
    const side=1-spot,aligned=features.m15*(side===0?1:-1);
    return aligned>=.5&&choices[side]?{side,maxPrice:earlyCap}:null;
  }
  if(mode==='follow'&&choices[spot])return {side:spot,maxPrice:earlyCap};
  if(mode==='fade'&&choices[1-spot])return {side:1-spot,maxPrice:earlyCap};
  if(mode==='fair'){
    const p=[features.p,1-features.p];
    const order=choices.map((x,side)=>({x,side,edge:x?p[side]-x.cost/x.qty:-Infinity})).sort((a,b)=>b.edge-a.edge);
    if(order[0].edge>=.025)return {side:order[0].side,maxPrice:earlyCap};
  }
  return null;
}

export function lateSignal(book,features,rate,mode,position=[0,0],threshold=.025) {
  if(mode==='none'||!features&&mode!=='cheap'&&mode!=='hedge')return null;
  const p=features?[features.p,1-features.p]:[.5,.5];
  const spot=features?.moveBps>=0?0:1,cheap=cheapSide(book);
  let desired=null;
  if(mode==='follow')desired=spot;
  else if(mode==='fade')desired=1-spot;
  else if(mode==='cheap')desired=cheap;
  else if(mode==='hedge')desired=position[0]===position[1]?null:position[0]<position[1]?0:1;
  else if(mode==='bounce'){
    if(cheap==null||features.m15*(cheap===0?1:-1)<.5)return null;
    desired=cheap;
  }
  const cap=side=>mode==='fair'?Math.min(.90,p[side]-.01):.90;
  if(mode==='fair'){
    const options=book.map((b,side)=>{
      const x=sweep(b[3],{dollars:clipDollars,maxPrice:cap(side)},rate);
      return {x,side,edge:x?p[side]-x.cost/x.qty:-Infinity};
    }).sort((a,b)=>b.edge-a.edge);
    if(options[0].edge<threshold)return null;
    desired=options[0].side;
  }
  if(desired==null||!sweep(book[desired][3],{dollars:clipDollars,maxPrice:cap(desired)},rate))return null;
  return {side:desired,maxPrice:cap(desired)};
}

export const openingOrder={shares:clipShares,maxPrice:earlyCap};
export const paperPolicy={id:'cheap-bounce-15-v1',early:'bounce',late:'bounce',first:10,earlyEnd:150,
  lateFirst:150,last:290,cooldown:15,maxAdds:4,delayMs:750,makerTtlMs:12000};

export function chooseIntent({book,features,sec,rates,position,opened,lastAdd,adds},policy=paperPolicy) {
  if(sec>=policy.first&&sec<policy.earlyEnd&&!opened){
    const signal=earlySignal(book,features,rates,policy.early);
    if(signal)return {...signal,kind:'opening',shares:clipShares};
  }
  if(sec>=policy.lateFirst&&sec<=policy.last&&adds<policy.maxAdds&&sec-lastAdd>=policy.cooldown){
    const signal=lateSignal(book,features,rates,policy.late,position);
    if(signal)return {...signal,kind:'addition',dollars:clipDollars,
      maxPrice:Math.min(signal.maxPrice,book[signal.side][3][0][0]+.02)};
  }
  return null;
}

export function makerIntent({book,features,sec,opened},policy=paperPolicy) {
  if(!features||opened||sec<policy.first||sec>=policy.earlyEnd)return null;
  const side=features.moveBps>=0?1:0;
  const slope=features.m15*(side===0?1:-1);
  const ask=book[side][3][0][0];
  if(slope<.5||ask<=earlyCap||ask>.52)return null;
  return {side,remaining:clipShares,price:earlyCap};
}

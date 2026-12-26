export function wsWinner(m,v,now){
 if(!m||v.event_type!=='market_resolved'||v.market!==m.condition||now<m.end*1000)return null
 const ms=Number(v.timestamp)
 if(!Number.isSafeInteger(ms)||ms<m.end*1000||ms>now+500||now-ms>120000)return null
 const tokens=v.assets_ids??v.asset_ids
 if(!Array.isArray(tokens)||tokens.length!==2||!m.tokens.every(t=>tokens.includes(t)))return null
 const w=m.tokens.indexOf(v.winning_asset_id)
 return (w===0||w===1)&&v.winning_outcome===(w?'Down':'Up')?w:null
}

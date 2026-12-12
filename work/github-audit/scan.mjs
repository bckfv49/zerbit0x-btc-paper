import fs from 'node:fs';
import path from 'node:path';

const root=path.resolve('work/github-audit');
const inv=JSON.parse(fs.readFileSync(path.join(root,'inventory.json'),'utf8'));
const flags={
  market:/\bgamma(?:-api)?\b|btc[-_]updown[-_]5m|markets?[_-]by[_-]slug/i,
  feeds:/chainlink|polybolt|rtds|ws-live-data|ws-subscriptions|binance|coinbase/i,
  books:/order[_ -]?book|best[_ -]?ask|best[_ -]?bid|bookTicker/i,
  orders:/\b(?:place|post|create|submit|cancel)[_A-Za-z]*(?:order|trade)|\b(?:FAK|FOK|post[_ ]?only)\b/i,
  sim:/paper[_ -]?trad|backtest|dry[_ -]?run|simulation/i,
  risk:/max[_ ]?(?:daily|drawdown|exposure|positions?|loss)|daily[_ ]?loss|kill[_ ]?switch|risk[_ ]?manager|reconcil/i,
  fees:/fee[_ ]?rate|feeRate|fee[_ ]?bps|taker[_ ]?fee|slippage|market impact/i,
  settle:/\bredeem\w*|outcomePrices|payouts|settle(?:ment)?\b/i,
  capital:/bankroll|wallet[_ ]?balance|max[_ ]?spend|position sizing/i,
  signing:/private[_ -]?key|wallet[_ -]?key|mnemonic|seed[_ -]?phrase|api[_ -]?secret|secret[_ -]?key/i,
  execution:/\b(?:eval|exec|execSync|spawnSync|execFile|subprocess\.(?:run|call|Popen)|os\.system|ctypes\.(?:CDLL|WinDLL)|pickle\.load|Marshal\.load|base64\.b64decode)\s*\(|(?:\bcurl\b|\bwget\b|Invoke-WebRequest).{0,180}\|\s*(?:bash|sh|iex|powershell)|\b(?:postinstall|preinstall)\s*"\s*:/i,
  transfer:/\b(?:transferFrom|sendTransaction|send_transaction|setApprovalForAll|approve\(|withdraw|send_raw_transaction)\b/i,
  lookahead:/look.?ahead|forward[_ -]?fill|bfill|shift\(\s*-\d/i,
};
const knownHost=/^(?:(?:[\w-]+\.)*(?:polymarket\.com|github\.com|githubusercontent\.com|pypi\.org|pythonhosted\.org|npmjs\.org|crates\.io|nodejs\.org|binance\.(?:com|us)|coinbase\.com|kalshi\.com|chain\.link|anthropic\.com|openai\.com|python\.org|telegram\.org|ethers\.org|alchemy\.com|sentry\.io|google\.com|vercel\.app|w3\.org|apache\.org|opensource\.org|gnu\.org|schema\.org|example\.(?:com|org)|docker\.com|docker\.io|dune\.com|rust-lang\.org|polygon\.technology|quicknode\.com|ankr\.com|publicnode\.com|amazonaws\.com|readthedocs\.io|mozilla\.org)|localhost)$/i;
const ignoreHuge=/\.(?:csv|ndjson|jsonl|lock|svg|log)$/i;
const seen=new Map();
function inspect(f) {
  if(seen.has(f.oid)) return seen.get(f.oid);
  const raw=fs.readFileSync(path.join(root,'text',`${f.oid}.txt`),'utf8');
  const lineHits={};
  const domains={};
  const hardcodedKey=[];
  const allLines=raw.split('\n');
  for(let ix=0; ix<allLines.length; ix++) {
    const line=allLines[ix];
    for (const [k,p] of Object.entries(flags)) {
      if(p.test(line)) {
        lineHits[k]??={count:0,lines:[]};
        lineHits[k].count++;
        if(lineHits[k].lines.length<15) lineHits[k].lines.push(ix+1);
      }
    }
    for(const m of line.matchAll(/\b(?:https?|wss?):\/\/([a-z0-9._-]+)(?::\d+)?/gi)) {
      const domain=m[1].toLowerCase();
      if(!knownHost.test(domain) && !domains[domain]) domains[domain]=ix+1;
    }
    if(/(?:private[_-]?key|api[_-]?secret|mnemonic)\s*['"]?\s*[:=]\s*['"]?(?:0x)?[0-9a-f]{48,}/i.test(line)) hardcodedKey.push(ix+1);
  }
  const result={lineHits,domains,hardcodedKey,lfs:raw.startsWith('version https://git-lfs.github.com/spec/v1\n')};
  seen.set(f.oid,result);
  return result;
}

const profiles=[];
for(const repo of inv) {
  const profile={name:repo.name,files:[]};
  profiles.push(profile);
  for(const f of repo.files) {
    if(f.read!=='text') continue;
    const result=inspect(f);
    profile.files.push({path:f.path,oid:f.oid,category:f.category,...result});
  }
}
fs.writeFileSync(path.join(root,'scans.json'),JSON.stringify(profiles));
console.log(`Read ${seen.size} distinct text blobs; walk includes ${profiles.reduce((sum,r)=>sum+r.files.length,0)} tracked text paths.`);
console.log('Docs, binaries, data and vendored content counts',JSON.stringify(Object.fromEntries([...new Set(inv.flatMap(r=>r.files.map(f=>f.category)))].map(c=>[c,inv.flatMap(r=>r.files).filter(f=>f.category===c).length]))));

const show=(r,p)=>{
  const fs=p.files.filter(f=>!['vendor_or_build','lock','asset_or_data'].includes(f.category)&&!ignoreHuge.test(f.path));
  const links=fs.filter(f=>Object.keys(f.domains).length).flatMap(f=>Object.keys(f.domains).map(host=>`${host}~${f.path}:${f.domains[host]}`));
  const risky=fs.filter(f=>f.hardcodedKey.length||f.lineHits.execution||f.lineHits.transfer).map(f=>`${f.path}(${f.hardcodedKey.length?'embedded-key ':''}${f.lineHits.execution?'exec ':''}${f.lineHits.transfer?'transfer':''})`);
  const rootCode=fs.filter(f=>f.category!=='docs'&&/\.(?:ts|tsx|js|mjs|cjs|sh|ps1|py|rs|go|ipynb|cs|java|cpp|rb)\b/i.test(f.path));
  const groups={};
  for(const key of ['market','feeds','books','orders','sim','risk','fees','settle','signing']) groups[key]=rootCode.filter(f=>f.lineHits[key]).sort((a,b)=>b.lineHits[key].count-a.lineHits[key].count).slice(0,4).map(f=>f.path);
  return {repo:r.name,stars:r.stars,status:r.status,desc:r.description,docs:fs.filter(f=>/(^|\/)readme/i.test(f.path)).map(f=>f.path).slice(0,7),code:rootCode.length,groups,risky:risky.slice(0,18),links:[...new Map(links.map(s=>[s.split('~')[0],s])).values()].slice(0,18)};
};
const sorted=inv.sort((a,b)=>b.stars-a.stars);
const summary=sorted.map(r=>show(r,profiles.find(p=>p.name===r.name)));
fs.writeFileSync(path.join(root,'profiles.json'),JSON.stringify(summary,null,2));

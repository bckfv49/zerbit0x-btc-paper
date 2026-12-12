import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve('work/github-audit');
const inv=JSON.parse(fs.readFileSync(path.join(root,'inventory.json'),'utf8'));
const profiles=JSON.parse(fs.readFileSync(path.join(root,'profiles.json'),'utf8'));
const [ranks,filter='.',pattern='',count='20']=process.argv.slice(2);
const fileRegex=new RegExp(filter,'i');
const lineRegex=pattern?new RegExp(pattern,'i'):null;
for(const rank of ranks.split(',').flatMap(s=>s.includes('-')?Array.from({length:Number(s.split('-')[1])-Number(s.split('-')[0])+1},(_,i)=>Number(s.split('-')[0])+i):Number(s))) {
  const profile=profiles[rank];
  const r=inv.find(r=>r.name===profile.repo);
  console.log(`\n${rank} ${r.name} ★${r.stars} (${r.commit??r.status})`);
  for(const f of r.files.filter(f=>fileRegex.test(f.path))) {
    console.log(`  ${f.path} (${f.lines??f.read})`);
    if(!lineRegex||f.read!=='text') continue;
    const raw=fs.readFileSync(path.join(root,'text',`${f.oid}.txt`),'utf8');
    const matches=raw.split('\n').map((line,i)=>({line,i})).filter(x=>lineRegex.test(x.line));
    for (const {line,i} of matches.slice(0,Number(count))) {
      const clean=line.replace(/\b(?:0x)?[0-9a-f]{48,}\b/gi,'[redacted long value]').replace(/https?:\/\/hooks\.slack\.com\/\S+/gi,'[redacted webhook URL]');
      console.log(`    ${i+1}: ${clean.trim().slice(0,235)}`);
    }
    if(matches.length>Number(count)) console.log(`    (${matches.length-Number(count)} other matches)`);
  }
}

import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const base = path.resolve('work/github-audit');
const api = JSON.parse(fs.readFileSync(path.join(base,'search-api.json'),'utf8'));
const decoder = new TextDecoder('utf-8', {fatal:true});
const blobDir = path.join(base,'text');
fs.mkdirSync(blobDir, {recursive:true});

function category(name) {
  if (/(^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|Cargo\.lock|uv\.lock|poetry\.lock|pnpm-lock\.yaml|bun\.lock|go\.sum|composer\.lock)$/i.test(name)) return 'lock';
  if (/(^|\/)(?:node_modules|venv|\.venv|vendor|dist|\.next|site-packages|target|__pycache__)(\/|$)/i.test(name)) return 'vendor_or_build';
  if (/\.(csv|jsonl|parquet|ndjson|log|sqlite|db|pyc|pkl|xlsx|zip|gz|png|jpg|jpeg|gif|webp|svg|ico|mp[34]|mov|webm|pdf|woff2?|ttf|bin|exe|dll|so)$/i.test(name)) return 'asset_or_data';
  if (/(^|\/)(?:readme|license|licence|copying|notice|changelog|authors|contributing|security|docs)(?:[.\/]|$)|\.(md|mdx|rst|txt)$/i.test(name) && !/(^|\/)(requirements|constraints).*\.txt$/i.test(name)) return 'docs';
  if (/(^|\/)(?:config|settings|\.github|\.vscode|\.idea|\.env[^/]*|Dockerfile|Makefile|Procfile|requirements[^/]*|\.git[^/]*|CNAME|\.dockerignore)(?:[.\/]|$)|\.(json|toml|ya?ml|ini|cfg|service|conf|properties)$/i.test(name)) return 'config';
  return 'source_or_other';
}

function batch(dir, records) {
  const buffer = execFileSync('git',['--git-dir',dir,'cat-file','--batch'],{
    input:records.map(row=>row.oid).join('\n')+'\n',maxBuffer:48*1024*1024
  });
  let cursor=0;
  for(const row of records) {
    const headerEnd=buffer.indexOf(10,cursor);
    const header=buffer.toString('ascii',cursor,headerEnd);
    if(header!==`${row.oid} blob ${row.size}`) throw Error(`Unexpected Git blob ${row.path}`);
    const content=buffer.subarray(headerEnd+1,headerEnd+1+row.size);
    cursor=headerEnd+1+row.size+1;
    let text;
    try { if(!content.includes(0)) text=decoder.decode(content); } catch {}
    if (text === undefined) { row.read='binary_or_non_utf8'; row.signature=content.subarray(0,12).toString('hex'); continue; }
    row.read='text';
    row.lines=text.length ? text.split(/\n/).length - Number(text.endsWith('\n')) : 0;
    const file=path.join(blobDir,`${row.oid}.txt`);
    if(!fs.existsSync(file)) fs.writeFileSync(file,content);
  }
  if (cursor!==buffer.length) throw Error('Unexpected end of Git batch');
}

const out=[];
for(const repo of api.items) {
  const mirror=path.join(base,'git',`${repo.id}.git`);
  const statusPath=path.join(base,'git',`${repo.id}.json`);
  const status=fs.existsSync(statusPath)?JSON.parse(fs.readFileSync(statusPath,'utf8')):{status:'pending'};
  const report={name:repo.full_name,id:repo.id,stars:repo.stargazers_count,forks:repo.forks_count,language:repo.language,
    license:repo.license?.spdx_id??null,branch:repo.default_branch,description:repo.description,pushed:repo.pushed_at,...status,files:[]};
  out.push(report);
  if(!status.commit) continue;
  const tree=execFileSync('git',['--git-dir',mirror,'ls-tree','-r','-l','-z',status.commit],{encoding:'utf8',maxBuffer:32*1024*1024});
  let rows=[], bytes=0;
  for(const entry of tree.split('\0').filter(Boolean)) {
    const [,mode,type,oid,size,file]=entry.match(/^(\d+) (\w+) ([a-f0-9]+)\s+(\d+|-)\t([^]*)$/)??[];
    if(!file) throw Error('Cannot parse Git tree');
    const row={path:file,mode,type,oid,size:Number(size)||0,category:category(file)};
    report.files.push(row);
    if(type!=='blob') {row.read='external_gitlink';continue;}
    if(row.size>24*1024*1024) {row.read='large_file_metadata_only';continue;}
    if(bytes+row.size>32*1024*1024 || rows.length===2000) {batch(mirror,rows);rows=[];bytes=0;}
    rows.push(row);bytes+=row.size;
  }
  if(rows.length) batch(mirror,rows);
}

fs.writeFileSync(path.join(base,'inventory.json'),JSON.stringify(out,null,2));
for(const r of out.sort((a,b)=>b.stars-a.stars)) {
  const f=r.files;
  const n=f.filter(x=>x.read==='text'&&['source_or_other','config'].includes(x.category));
  console.log(`${String(r.stars).padStart(3)} | ${String(f.length).padStart(5)} | ${String(n.length).padStart(4)} | ${r.status} | ${r.name} | ${r.license??'-'}`);
}
const all=out.flatMap(r=>r.files);
console.log('Totals',out.length,all.length,Object.fromEntries([...new Set(all.map(x=>x.read))].map(k=>[k,all.filter(x=>x.read===k).length])));

import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {gunzipSync,inflateRawSync} from 'node:zlib';

const root=path.resolve('work/github-audit');
const repos=JSON.parse(fs.readFileSync(path.join(root,'inventory.json'),'utf8'));
const seen=new Map();
const files=[];

function safeTextSummary(buf,name) {
  if(buf.subarray(0,2).equals(Buffer.from([0xff,0xfe]))) return {encoding:'UTF-16LE',lines:buf.toString('utf16le').split('\n').length};
  if(buf.subarray(0,2).equals(Buffer.from([0xfe,0xff]))) return {encoding:'UTF-16BE',lines:Buffer.from(buf.subarray(2)).swap16().toString('utf16le').split('\n').length};
  if(buf.subarray(0,1024).includes(0)) return null;
  const jsonl=/\.(?:jsonl|ndjson)$/i.test(name);
  const json=/\.json$/i.test(name);
  const csv=/\.csv$/i.test(name);
  let lines=0;
  for(let i=buf.indexOf(10);i!==-1;i=buf.indexOf(10,i+1)) lines++;
  const first=buf.toString('utf8',0,Math.min(buf.indexOf(10)>0?buf.indexOf(10):buf.length,16000));
  let schema;
  if(jsonl){try{schema=Object.keys(JSON.parse(first));}catch{}}
  if(csv) schema=first.slice(0,450).split(',').map(s=>s.trim());
  return {format:jsonl?'JSONL':json?'JSON':csv?'CSV':'text',lines:lines+Number(buf.at(-1)!==10&&buf.length>0),schema};
}

function zipSummary(buf) {
  const eocd=buf.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(eocd<0) throw Error('ZIP directory missing');
  const count=buf.readUInt16LE(eocd+10);
  let pos=buf.readUInt32LE(eocd+16);
  const entries=[];
  for(let i=0;i<count;i++) {
    if(buf.readUInt32LE(pos)!==0x02014b50) throw Error('Unexpected ZIP directory record');
    const flags=buf.readUInt16LE(pos+8), method=buf.readUInt16LE(pos+10), compressed=buf.readUInt32LE(pos+20), size=buf.readUInt32LE(pos+24);
    const n=buf.readUInt16LE(pos+28), extra=buf.readUInt16LE(pos+30), comment=buf.readUInt16LE(pos+32), loc=buf.readUInt32LE(pos+42);
    const name=buf.toString('utf8',pos+46,pos+46+n);
    const entry={name,size,encrypted:Boolean(flags&1)};
    pos+=46+n+extra+comment;
    if(!entry.encrypted&&size&&size<4*1024*1024&&buf.readUInt32LE(loc)===0x04034b50) {
      const start=loc+30+buf.readUInt16LE(loc+26)+buf.readUInt16LE(loc+28);
      const data=buf.subarray(start,start+compressed);
      let decoded;
      if(method===0) decoded=data;
      else if(method===8) decoded=inflateRawSync(data,{maxOutputLength:4*1024*1024});
      if(decoded?.subarray(0,2).toString('ascii')==='MZ') entry.format='Windows PE/DOS header';
      else if(decoded) entry.format=safeTextSummary(decoded,name)?.format??'binary';
    }
    entries.push(entry);
  }
  return {format:'ZIP',entries};
}

for(const repo of repos) for(const f of repo.files) {
  if(f.read==='text') continue;
  const file={repo:repo.name,path:f.path,oid:f.oid,size:f.size};
  files.push(file);
  if(seen.has(f.oid)) {Object.assign(file,seen.get(f.oid));continue;}
  let details;
  try{
    const buf=execFileSync('git',['--git-dir',path.join(root,'git',`${repo.id}.git`),'cat-file','blob',f.oid],{maxBuffer:110*1024*1024});
    if(buf.subarray(0,4).toString('hex')==='504b0304') details=zipSummary(buf);
    else if(buf.subarray(0,2).toString('hex')==='1f8b') {
      const data=gunzipSync(buf,{maxOutputLength:90*1024*1024});
      const type=data.toString('ascii',257,262)==='ustar'?'tar':safeTextSummary(data,f.path.replace(/\.gz$/i,''));
      details={format:'GZIP',uncompressed:data.length,inner:type};
    }else if(buf.subarray(0,8).toString('hex')==='89504e470d0a1a0a') details={format:'PNG',width:buf.readUInt32BE(16),height:buf.readUInt32BE(20)};
    else if(buf.subarray(0,3).toString('hex')==='ffd8ff') details={format:'JPEG'};
    else if(/\.(ico|icns|woff2|pyc)$/i.test(f.path)) details={format:path.extname(f.path).slice(1).toUpperCase(),header:buf.subarray(0,4).toString('hex')};
    else details=safeTextSummary(buf,f.path)??{format:'unknown_binary',header:buf.subarray(0,12).toString('hex')};
  }catch(e){details={format:'read_error',message:String(e.message).split('\n')[0]};}
  seen.set(f.oid,details);
  Object.assign(file,details);
}
fs.writeFileSync(path.join(root,'artifacts.json'),JSON.stringify(files,null,2));
console.log(`Read ${seen.size} distinct previously unclassified blobs (${files.length} files).`);
for(const f of files.filter(f=>!['PNG','JPEG','ICO','ICNS','WOFF2','PYC','GZIP'].includes(f.format))) console.log(JSON.stringify(f));
console.log('Compressed formats',files.filter(x=>x.format==='GZIP').reduce((o,f)=>{const k=(f.inner?.format??f.inner??'unknown');o[k]=(o[k]??0)+1;return o;},{}));

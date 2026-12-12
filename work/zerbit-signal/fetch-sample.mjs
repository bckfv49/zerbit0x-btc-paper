import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createWriteStream} from 'node:fs';
const root=path.resolve('work/zerbit-signal');
const manifest=JSON.parse(await fs.readFile(path.join(root,'meta-2.json')));
const release=JSON.parse(await fs.readFile(path.join(root,'meta-1.json')));
const save=path.join(root,'dec09');
await fs.mkdir(save,{recursive:true});
const files=manifest.files.filter(f=>!f.name.includes('-price_change-'));
await Promise.all(files.map(async f=>{
  const asset=release.assets.find(a=>a.name===f.name);
  const file=path.join(save,f.name);
  for(let n=0;;n++){
    try {
      const r=await fetch(asset.browser_download_url,{signal:AbortSignal.timeout(180000)});
      if(!r.ok) throw Error(`${r.status} ${asset.browser_download_url}`);
      const hash=createHash('sha256');
      const hashBytes=new Transform({transform(chunk,_,cb){hash.update(chunk);cb(null,chunk);}});
      await pipeline(Readable.fromWeb(r.body),hashBytes,createWriteStream(file));
      if(hash.digest('hex')!==f.sha256)throw Error('checksum mismatch');
      console.log(f.name,f.bytes,'verified');
      break;
    }catch(e){if(n===2)throw e;await new Promise(r=>setTimeout(r,500));}
  }
}));

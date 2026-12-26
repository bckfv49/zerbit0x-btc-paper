"""Paper-only end-to-end replay, run with Python 3.10+ and Node 24."""
from pathlib import Path
import tempfile,subprocess,sys,os,time,contextlib,sqlite3,json
p=Path(__file__).resolve().parent
root=sys.argv[1]
assert __debug__ and root in ('baseline','candidate')
def read(f):return f.read_text(encoding="utf-8-sig")
def write(f,s):f.write_bytes(s.encode('utf-8'))
def rep(s,q,w):
 assert s.count(q)==1, (q,s.count(q))
 return s.replace(q,w)
src=read(p/'depth-live.mjs')
denv={k:v for k,v in os.environ.items() if k.upper() in ('PATH','SYSTEMROOT','TEMP','TMP','TMPDIR','HOME','USERPROFILE','WINDIR','LOCALAPPDATA','COMSPEC','PATHEXT')}
denv.update(PAPER_ONLY='1',PULSE_NATIVE='off',NODE_NO_WARNINGS='1',NO_COLOR='1',PULSE_KEEP_FIVE='1',PULSE_WIRE='js')
def cmd(scen,mode='same'):
 return ['node','--input-type=module','-',str((p/root/'opt').resolve()),scen,mode]
def do(w,js,scen,mode='same',**more):
 w.mkdir(exist_ok=True)
 res=subprocess.run(cmd(scen,mode),input=js.encode(),env=dict(denv,STATE_DIRECTORY=str(w),**more),cwd=w,capture_output=True,timeout=60)
 if res.returncode:
  raise RuntimeError((scen,res.returncode,res.stdout.decode(errors='replace')[-250:],res.stderr.decode(errors='replace')[:680]))
 return json.loads(res.stdout)
def seedDb(w):
 db=w/'seed'
 outcome=do(db,src,'seed')
 assert outcome['outcome']['available']==39.9806
 return db/'paper.sqlite'
def setup(w,src=None):
 w.mkdir(exist_ok=True)
 if src:
  with contextlib.closing(sqlite3.connect(src)) as f,contextlib.closing(sqlite3.connect(w/'paper.sqlite')) as t:
   f.backup(t)
def dbinfo(w):
 with contextlib.closing(sqlite3.connect(w/'paper.sqlite')) as f:
  f.row_factory=sqlite3.Row
  assert f.execute("pragma integrity_check").fetchone()[0]=='ok'
  rows=[dict(z) for z in f.execute("select start,at,state,hold,reason,spent,pnl,json_extract(detail,'$.unknownAt') as unknownAt,json_extract(detail,'$.tr.observedAt') as observedAt, json_extract(detail,'$.tr.depthProof.seq') as proofSeq from trades where model='late' and start>=1797991200 order by at")]
  return dict(rows=rows,**dict(f.execute("select count(*) n,sum(state='unknown') as unknown,round(4114-sum(hold)+sum(pnl),7) as free from trades where model='late'").fetchone()))
def startscript():
 js=src.split('if(seed){\n for(let i=0;i<194;i++)')[0]
 assert js.endswith('}\n')
 js=rep(js,"fs.writeFileSync('twap60.jsonl','')","if(!fs.existsSync('twap60.jsonl'))fs.writeFileSync('twap60.jsonl','')")
 js=rep(js,'target:start*1000+200100','target:start*1000+200100+Number(process.env.SHIFT||0)')
 return js
# A deterministic timing sensitivity test. Never assumes the real network delay.
samples=json.loads(read(p/'age-116.json'))
assert len(samples)==116
tm=startscript()+"""
const samples=JSON.parse(process.env.DELAYS)
const lag=Number(process.env.LAG)
const rows=[]
for(let i=0;i<samples.length;i++){
 const [age,kind]=samples[i]
 await begin(i,i===0)
 const q=reader.prepare("select at,state,reason,hold,detail from trades where start=? and model='late'")
 assert.equal(q.get(m.start)?.state,'sending','no decision: '+i)
 if(kind==='book_reconnect'){
  advance(m.target+110)
  feeds.lanes[1].socket.onclose({code:1006})
 }else{
  send(175-age+lag,delta(2,175-age,kind==='cap_or_depth'?20:100))
  send(176+lag,delta(3,176,96))
 }
 const a=q.get(m.start),tr=JSON.parse(a.detail).tr
 rows.push([i,age,kind,a.state,a.reason,a.hold,tr?.at-a.at,tr?.observedAt-a.at])
 close(290)
}
await stop()
const rep=JSON.parse(fs.readFileSync('status.json','utf8')),a=rep.accounts['five|S1 Late']
assert.equal(a.attempts,rows.length)
write(JSON.stringify({lag,rows,attempts:a.attempts,summary:a.unknownByReason,exposure:a.unknownExposure,n:a.unknown}))
"""
with tempfile.TemporaryDirectory(prefix='five-clock-') as name:
 w=Path(name).resolve()
 records=[]
 for lag,n in zip([0,1,2,5,7,24],[6,66,100,115,116,116],strict=True):
  c=do(w/str(lag),tm,'clock',LAG=str(lag),DELAYS=json.dumps(samples))
  assert c['n']==n and c['attempts']==116
  print(root,lag,c['n'],c['exposure']['cash'],flush=True)
  records.append(c)
with Path(sys.argv[2]).open('x',encoding='utf-8') as f:json.dump(records,f,indent=1)

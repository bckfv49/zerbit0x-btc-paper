from pathlib import Path
import tempfile,hashlib,zipfile,os,subprocess,re,json,sys,shutil,csv,io,contextlib

env={k:v for k,v in os.environ.items() if k.upper() in ('PATH','SYSTEMROOT','TEMP','TMP','TMPDIR','HOME','USERPROFILE','WINDIR','LOCALAPPDATA','COMSPEC','PATHEXT')}
env.update(PAPER_ONLY='1',PULSE_NATIVE='off',NODE_NO_WARNINGS='1',NO_COLOR='1')
def runtest(tag,variant,where,test,mode='same',seedfile=None,only='1',three=False):
 root=tag/variant/'opt'
 cwd=where/(variant+'-'+test+'-'+mode+'-'+only+'-'+str(int(three))+'-'+str(int(bool(seedfile))))
 cwd.mkdir()
 if seedfile:
  import sqlite3
  with contextlib.closing(sqlite3.connect(seedfile)) as src,contextlib.closing(sqlite3.connect(cwd/'paper.sqlite')) as dst:
   src.backup(dst)
   assert dst.execute("select count(*) from trades where model='late' and state='unknown'").fetchone()[0]==194
 r=subprocess.run(['node','--input-type=module','-',str(root.absolute()),test,mode],input=js.encode(),env=dict(env,STATE_DIRECTORY=str(cwd.absolute()),PULSE_KEEP_FIVE=only,THREE=str(int(three)),PULSE_WIRE='js'),
        cwd=cwd,capture_output=True,timeout=140)
 if r.returncode:
  raise RuntimeError((test,mode,r.stdout.decode(errors='replace')[-320:],r.stderr.decode(errors='replace')[:1300]))
 raw=r.stdout.decode().strip()
 result=json.loads(raw)
 if test=='seed':return cwd/'paper.sqlite',result
 if seedfile:assert result["checks"][0]["available"]==39.9806
 return result



tag=Path(__file__).resolve().parent
js=(tag/'depth-live.mjs').read_text(encoding='utf-8')
variant=sys.argv[1]
assert variant in ('baseline','candidate') and __debug__
allruns=[]
with tempfile.TemporaryDirectory(prefix='five-depth-') as name:
 w=Path(name).resolve()
 seed,z=runtest(tag,variant,w,'seed')
 assert z["outcome"]["available"]==39.9806 and z["outcome"]["unknown"]==194
 def case(sc,mode="same",funded=False,only="1",three=False):
  out=runtest(tag,variant,w,sc,mode,None if funded else seed,only,three)
  allruns.append(dict(funded=funded,three=three,keep=only,**out))
 for sc in ['twins','twins-reverse','split','twins-dust','twins-dust-reverse','split-dust','parts','parts-reverse','parts-dust','parts-dust-reverse','thin','dust','above','zero','capjump','edgeshort','edgefull','mirror','mirror-reverse','wronggrid','wrongask','twins-early','twins-exact','twins-late','twins-laneConflict','rows','rows-reverse','repeat','valid']:
  case(sc)
 for sc in ['twins','split','twins-dust','split-dust','twins-reverse','gap','twins-late','parts','parts-reverse','parts-dust','parts-dust-reverse']:
  case(sc,'next')
 case('split','next',True)
 case('twins',three=True)
 case('twins',only='0')
 case('twins-dust',three=True)
 for sc in ('parts-edge','parts-edge-reverse','parts-ok','parts-ok-reverse','parts-separate','parts-separate-reverse','stagger','stagger-dust'):
  case(sc)
def assess(r):
 s=r['scenario']
 a=r['raw'][0]
 assert a['detail']['reserve']==21.0001 and a['detail']['tr']['at']==a['detail']['at']+175
 assert r['cap']==.945 and a['detail']['order']['dollars']==20
 assert len(r['reopen'])==2 and r['reopen'][0]==r['reopen'][1]
 assert r['checks'][1]['available']==(4092.9999 if r['funded'] else 18.9805)
 success=s in ('valid','edgefull','mirror-reverse')
 miss=s in ('thin','dust','above','capjump','edgeshort','repeat','parts-ok','parts-ok-reverse')
 state='open' if success else 'miss' if miss else 'unknown'
 assert a['state']==state, 'expected '+state+' got '+str((a['state'],a['reason']))
 assert a['hold']=={'miss':0,'open':20.09,'unknown':21.0001}[state]
 if miss:
  tr=a['detail']['tr']
  assert a['reason']==('depth_consumed' if s=='dust' else 'cap_or_depth')
  assert tr.get('depthProof'), 'missing persisted depthProof'
  assert tr['depthProof']['seq']==tr['seq'] and tr['depthProof']['limit']==r['cap']
 if s.startswith(('twins','rows','stagger')) and s!='twins-laneConflict':
  assert any(e['kind']=='paired reset' for e in r['events']), 'collision escaped publisher'
 if s.startswith('parts') and not miss:
  assert a['reason']=='ambiguous_boundary', 'order-dependent boundary'
 second=miss or r['funded']
 assert len(r['raw'])==1+int(second)
 if second:
  secondRow=r['raw'][1]
  assert secondRow['state']=='open' and secondRow['hold']==20.09 and secondRow['spent']==20
  assert secondRow['detail']['at']-a['detail']['at']==(1600 if r['mode']=='same' else 300000)
  assert secondRow['detail']['tr']['fill']['fee']==.09
 if r['mode']=='next':assert r['holds']['late'].get('cash',0)==int(not second)
 if not r['funded']:
  assert r['account']['available']==(18.9805 if state=='unknown' else 19.8906)
 assert r['account']['pending']==int(second or success)
 assert r['account']['unknown']==int(state=='unknown')+(0 if r['funded'] else 194)
 assert r['reopen'][0]['available']==r['account']['available']
fails=0
for r in allruns:
 try:assess(r);r['test']='PASS'
 except AssertionError as fault:
  fails+=1;r['test']='FAIL';r['diagnostic']=str(fault) or 'assertion at line '+str(fault.__traceback__.tb_next.tb_lineno)
 print(r['test'],r['scenario'],r['mode'],r['funded'],r['keep'],r['three'],[(x['state'],x['reason']) for x in r['raw']],r['account']['available'],r['holds']['late'].get('cash',0),r.get('diagnostic',''))
if len(sys.argv)>2:
 with Path(sys.argv[2]).open('x',encoding='utf-8') as f:json.dump(dict(seed=z,tests=allruns),f,ensure_ascii=False,indent=2)
print('RUNS',len(allruns),'FAIL',fails)
sys.exit(int(bool(fails)))

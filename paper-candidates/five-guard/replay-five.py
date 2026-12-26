from pathlib import Path
import tempfile,hashlib,zipfile,os,subprocess,re,json,sys,shutil,csv,io,contextlib
tag=Path(__file__).resolve().parent
js=(tag/'replay-five.mjs').read_text(encoding='utf-8')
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
 print(variant[0],only,int(three),test,mode,result['cap'],[(x['state'],x['reason']) for x in result['raw']],result['account']['available'],result['holds']['late'].get('cash',0))
 return result

results=[]
with tempfile.TemporaryDirectory(prefix='pulse-replay-') as name:
 w=Path(name).resolve()
 seed,z=runtest(tag,'candidate',w,'seed')
 assert z['outcome']['available']==39.9806 and z['outcome']['unknown']==194
 def test(sc,mode="same",variant="candidate",funded=False,only="1",three=False):
  out=runtest(tag,variant,w,sc,mode,None if funded else seed,only,three)
  a=out['raw'][0]
  assert out['checks'][1]['available']==(4092.9999 if funded else 18.9805)
  assert out['checks'][1]['rows'][0]['state']=='sending'
  assert a['detail']['reserve']==21.0001
  if sc=='nestedSlow':
   assert a['state']=='open' and len(out['raw'])==1
  elif sc=='restSlow':
   assert a['state']=='miss' and a['reason']=='off_tick' and not a['hold']
   v=a['detail']['tr']
   assert v.get('offTickProof')
   assert out['raw'][1]['state']=='open' and out['raw'][1]['hold']==20.09
   assert out['account']['available']==(4093.91 if funded else 19.8906)
   if 'Slow' in sc and mode=='same':
    assert not any(e['kind'] in ('paired reset','paired socket closed') and e['rx']<=1790 for e in out['events'])
  else:
   reason='uncertain_tick' if 'Late' in sc else 'off_tick_book' if 'Aligned' in sc else 'book_reconnect' if ('ProducerEarly' in sc or sc=='websocket') else 'off_tick'
   assert a['state']=='unknown' and a['reason']==reason and a['hold']==21.0001
   assert out['account']['unknownExposure']['alert']
   if mode=='next' and funded:
    assert out['raw'][1]['state']=='open' and out['account']['available']==4072.9099
   else:
    assert len(out['raw'])==1
    if mode=='next':assert out['holds']['late']['cash']==1
    assert out['account']['available']==(4092.9999 if funded else 18.9805)
  results.append(dict(variant=variant,fullBalance=funded,keepFive=only,lanes=3 if three else 2,**out))
 for sc in ['restDirtySlow','restSlow','restDirty','restDirtyProducerEarly','restDirtyEdgeSlow','restDirtyLateSlow','restDirtyAlignedSlow','websocket','nestedSlow']:
  test(sc)
 for sc in ['restDirty','restDirtyLate','restDirtyProducerEarly','websocket']:
  test(sc,'next')
 test('restDirtyLate','next',funded=True)
 test('restDirtySlow',funded=True)
 test('restDirtySlow',only='0')
 test('restDirtySlow',three=True)
 test('restDirtySlow',variant='baseline')
 test('restDirty','next',variant='baseline')
 test('restDirty','next',funded=True)
 print('RUNS',len(results))
 if '--json' in sys.argv:
  with Path(sys.argv[sys.argv.index('--json')+1]).open('x',encoding='utf-8') as f:
   json.dump(dict(seed=z,tests=results),f,indent=2,ensure_ascii=False)

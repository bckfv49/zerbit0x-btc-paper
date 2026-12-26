"""Check that the shadow summary counts only held late_book rows. Python 3.10+."""
import csv, io, json, hashlib, subprocess, sys, tempfile, sqlite3
from pathlib import Path
from contextlib import closing
p=Path(sys.argv[1])
tool=p/'shadow-report.py'
assert tool.is_file(), 'missing shadow-only report'
with tempfile.TemporaryDirectory() as name:
 db=Path(name)/'paper.sqlite'
 with closing(sqlite3.connect(db)) as conn:
  conn.execute('CREATE TABLE trades(model,state,reason,hold,detail)')
  with conn:
   for model,reason in [('late','late_book'),('late','book_reconnect'),('adaptive','late_book')]:
    conn.execute("INSERT INTO trades VALUES(?,'unknown',?,21.0001,'{}')",(model,reason))
   rows=json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
   for x in rows:
    if x['name'].startswith('shadow '):
     r=x['data']['row']
     conn.execute('INSERT INTO trades VALUES(?,?,?,?,?)',tuple(r[k] for k in ('model','state','reason','hold','detail')))
 before=hashlib.sha256(db.read_bytes()).digest()
 report=subprocess.check_output([sys.executable,'-B',str(tool),str(db)],text=True)
 assert before==hashlib.sha256(db.read_bytes()).digest()
 result=list(csv.DictReader(io.StringIO(report)))
 for method in ('strict','economic'):
  for u in (0,1,2,6):
   found={(r['model'],r['shadow_only']):int(r['orders']) for r in result if r['method']==method and int(r['band_ms'])==u}
   assert found['late','unavailable']==1 and found['adaptive','unavailable']==1
   assert sum(found.values())==16
   if method=='economic':
    assert found['late','open']==(8 if u else 9)
    assert found.get(('late','miss'),0)==(0 if u else 4)
    assert found['late','unknown']==(6 if u else 1)
 print('PASS read-only shadow summary')

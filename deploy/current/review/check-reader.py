"""Offline exercise of Pulse status, query errors and a complete stdout snapshot."""
import contextlib
import io
import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
with patch.object(sqlite3,'connect',side_effect=AssertionError('unexpected database on import')):
    import read

def empty(*args,**kwargs):
    return {},None

def broken():
    raise ValueError('raw input must stay private')

stamp=1797873600000
coverage=SimpleNamespace(cache={},save_coverage=lambda:None,
    coverage=lambda service,status:dict(service=service,gaps=[],readyPercent=90))
extensions=dict(
    coverage=coverage, strict=SimpleNamespace(derive=lambda *args:{}),
    first_entry=SimpleNamespace(derive_first=lambda *args:{}),
    reaction=SimpleNamespace(derive=empty),near_compare=SimpleNamespace(compare=lambda *a:None),
    five=SimpleNamespace(read_five=broken),focus=SimpleNamespace(read_focus=empty),
    minute=SimpleNamespace(read_minute=empty),reaction_live=SimpleNamespace(read_live=empty),
    fast_combo=SimpleNamespace(compare=empty,KEY='combo'),traders=SimpleNamespace(read_traders=empty),
    ab=SimpleNamespace(load_ab=lambda accounts:None))

connections=[]
handles=[]
def source(path,*args,**kwargs):
    if path.endswith('wallets.json'):
        raise FileNotFoundError
    assert path.endswith('/status.json')
    handle=io.StringIO(json.dumps(dict(time=stamp,started=stamp-600000,entrySince=stamp-300000)))
    handles.append(handle)
    return handle

connect=sqlite3.connect
def database(path,**kwargs):
    assert path.endswith('?mode=ro') and kwargs['uri']
    db=connect(':memory:')
    connections.append(db)
    db.execute('create table samples(data text)')
    if '/zerbit-down/' in path:
        row=dict(start=300,side=1,payouts=[0,1000000],trade=dict(fill=dict(cost=7.5,qty=20)))
        db.execute('insert into samples values(?)',(json.dumps(row),))
    if '/zerbit-bad/' in path:
        db.execute("insert into samples values('bad json')")
    return db

out,err=io.StringIO(),io.StringIO()
with patch.dict(sys.modules,extensions), patch('builtins.open',source), \
        patch.object(sqlite3,'connect',database), patch.object(read,'load_legacy',return_value=({},[])), \
        patch.object(read,'derive',return_value={}),contextlib.redirect_stdout(out),contextlib.redirect_stderr(err):
    read.main()
    try:
        read.read('bad',{'bad':'trade'})
    except json.JSONDecodeError:
        pass
    else:
        raise AssertionError('malformed row accepted')

result=json.loads(out.getvalue())
assert result['entrySince']==stamp//1000-300
assert result['accounts']['Replica Down']['points']==[[600,12.5,1]]
assert result['five'] is None and not result['shadowError']
assert 'five accounts unavailable ValueError' in err.getvalue() and 'broken@' in err.getvalue()
assert 'raw input' not in err.getvalue()
assert all(f.closed for f in handles)
for db in connections:
    try:
        db.execute('select 1')
    except sqlite3.ProgrammingError:
        continue
    raise AssertionError('database not closed')
print('PASS Pulse snapshot, optional failure isolation and resource cleanup')

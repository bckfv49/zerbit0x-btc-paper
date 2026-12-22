"""Exercise dashboard memoization against fresh reads, without external services."""
from pathlib import Path
import contextlib
import json
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
import refresh
import read

memo=refresh.Memo()
def snapshot(cache, t):
    for obj in [read.accounts,read.journals,read.paired,read.observations]:
        obj.clear()
    read.first_obs=t
    read.memo=cache
    if cache:cache.begin()
    read.read_samples('competition',{},'paper',dict(time=123),db)
    if cache:cache.end()
    return json.dumps([read.accounts,read.journals,read.observations],sort_keys=True),dict(read.paired)

def compare(t, hits, misses):
    a=snapshot(memo,t)
    assert a==snapshot(None,t)
    assert (memo.hits,memo.misses)==(hits,misses)
    return a

def sample(i):
    return dict(model='v3',accounts=['v3'],start=1797865200,side=0,leg='early',
                at=1797865200000+i,sec=0,condition='a',commonId=str(i),
                control={'fill':{'cost':7.,'qty':10},'prints':[{'n':3}]})

with patch.dict(sys.modules,coverage=SimpleNamespace(coverage=lambda m,s:{})), \
        contextlib.closing(sqlite3.connect(':memory:')) as db:
    db.execute('create table samples(data text)')
    db.executemany('insert into samples values(?)',[(json.dumps(sample(i)),)for i in range(513)])
    before=compare(0,0,3)
    assert len(read.observations)==513
    assert compare(0,3,0)==before
    assert compare(1797865202000,3,0)!=before and not read.observations
    settled=dict(sample(0),settledMs=1797865501000,payouts=[1000000,0])
    db.execute('update samples set data=? where rowid=1',(json.dumps(settled),))
    assert compare(0,2,1)!=before
    assert read.accounts['control|V3']['points']==[[1797865500,3.,1]]
    settled['payouts'].reverse()
    db.execute('update samples set data=? where rowid=1',(json.dumps(settled),))
    compare(0,2,1)
    assert read.accounts['control|V3']['points']==[[1797865500,-7.,1]]
    db.execute('delete from samples where rowid>=513')
    compare(0,2,0)
    assert len(memo.entries)==2
    db.execute("update samples set data='!' where rowid=1")
    try:snapshot(memo,0)
    except json.JSONDecodeError:pass
    else:raise AssertionError('stale data after invalid update')

with tempfile.TemporaryDirectory() as work:
    dest=Path(work)/'data'
    dest.write_bytes(b'old')
    def fail(*a,**kw):
        print('incomplete')
        raise ValueError('simulated failure')
    with patch.object(refresh.runpy,'run_path',fail):
        try:refresh.render(memo,dest)
        except ValueError:pass
        else:raise AssertionError('failure hidden')
    assert dest.read_bytes()==b'old'
    with patch.object(refresh.runpy,'run_path',lambda *a,**kw:print('ok')):
        refresh.render(memo,dest)
    assert dest.read_text().strip()=='ok'

import legacy
with tempfile.TemporaryDirectory() as work:
    f=Path(work)/'journal.jsonl'
    slug='btc-updown-5m-1797865200'
    def row(data):
        return json.dumps(data,separators=(',',':')).encode()+b'\n'
    partial=row(dict(type='fill',market=slug,seq=1))
    end=row(dict(type='settled',market=slug,seq=2,pnl=3.,realizedPnl=3.))
    wallet=dict(serial=1,realized=0,fillCount=1,marketsSettled=0,positions={'a':dict(slug=slug)})
    f.write_bytes(partial+end[:9])
    assert legacy.journal_points(f,wallet)['pending']==1
    f.write_bytes(partial+end)
    try:legacy.journal_points(f,wallet)
    except ValueError:pass
    else:raise AssertionError('uncommitted wallet mismatch')
    wallet.update(serial=2,realized=3000000,marketsSettled=1,positions={})
    assert legacy.journal_points(f,wallet)['points']==[[1797865500,3.,1]]
    f.write_bytes(partial+end.replace(b'3.0',b'4.0'))
    wallet['realized']=4000000
    assert legacy.journal_points(f,wallet)['points']==[[1797865500,4.,1]]
    f.write_bytes(b'')
    wallet.update(serial=0,realized=0,fillCount=0,marketsSettled=0)
    assert legacy.journal_points(f,wallet)['points']==[]
print('Dashboard equality, corrections, rolling cutoff, cache eviction, journal replay, atomic publish OK')

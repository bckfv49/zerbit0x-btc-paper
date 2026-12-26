"""Read-only dashboard regressions. Use generated records, no services or device state."""
import contextlib
import io
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
import read
import refresh

def run(root):
    path=root/'execution-version.json'
    assert read.execution_version(path) is None
    for bad in ['!', '{}', '{"since":true,"version":"x"}', '{"since":1797865200000,"version":"x"}']:
        path.write_text(bad)
        with contextlib.redirect_stderr(io.StringIO()):
            assert read.execution_version(path)==dict(invalid=True)
    data={'since':1797865201,'version':'test-1'}
    path.write_text(json.dumps(data))
    assert read.execution_version(path)==data

    ab=root/'pulse-ab'
    ab.mkdir()
    with contextlib.closing(sqlite3.connect(ab/'paper.sqlite')) as db,db:
        db.execute('create table orders(model text,body text)')
        db.executemany('insert into orders values("rep",?)',[
            (json.dumps(row),) for row in [
                dict(qty=0,ended='watermark_late'),dict(qty=0,ended='ttl'),
                dict(qty=0,waiting=True),dict(qty=10,ended='ttl')]])
    five=root/'pulse-five'
    five.mkdir()
    (five/'status.json').write_text(json.dumps(dict(start=1797865200,holds=dict(fav=dict(book=42)))))
    with contextlib.closing(sqlite3.connect(five/'paper.sqlite')) as db,db:
        db.execute('create table trades(model text,state text,reason text)')
        db.executemany('insert into trades values("fav",?,?)',[
            ('paid',''),('excluded','cash'),('miss','cap_or_depth')])
    main=dict(id='rep',attempts=4,filled=1,miss=2)
    a1=dict(attempts=2,blocked=1,started=1797865200000)
    read.execution_reasons({'ab|Replica':main,'five|A1 Fav':a1},root)
    assert main['unfilledReasons']==dict(watermark_late=1,ttl=1)
    assert a1['unfilledReasons']==dict(cap_or_depth=1)
    assert a1['beforeOrder']==dict(cash=1)
    assert a1['checks']==dict(book=42)
    mismatch=dict(id='rep',attempts=5,filled=1,miss=2)
    read.execution_reasons({'ab|Replica':mismatch},root)
    assert 'unfilledReasons' not in mismatch
    with patch.dict(sys.modules,coverage=SimpleNamespace(coverage=lambda m,s:{})), \
            contextlib.closing(sqlite3.connect(':memory:')) as db:
        db.execute('create table samples(data text)')
        base=dict(start=1797865200,leg='big',sec=65,side=0,payouts=[1000000,0])
        events=[dict(reason='entry_price'),dict(reason='cash'),dict(reason='watermark_late'),
                dict(endReason='ttl'),dict(reason='pre_signal_book'),dict(resting=True),dict(pending=True),
                dict(fill=dict(cost=7,qty=10),endReason='ttl')]
        db.executemany('insert into samples values(?)',[(json.dumps(dict(base,trade=e)),)for e in events])
        memo=read.memo=refresh.Memo()
        for i in range(2):
            memo.begin()
            read.read_samples('replica',{'Replica':'trade'},'paper',
              dict(time=1797865800000,transport='shared',sourceSkips=dict(no_fresh_book=84)),db)
            memo.end()
            a=read.accounts['Replica']
            assert a['beforeOrder']==dict(entry_price=1,cash=1)
            assert a['unfilledReasons']==dict(ttl=1,watermark_late=1,pre_signal_book=1)
            assert a['sharedBookChecks']==84
            assert a['points']==[[1797865500,3,1]] and memo.hits==i

with tempfile.TemporaryDirectory() as work:
    run(Path(work))
print('PASS version file, ledger errors, missing proof, partial fill, before-order checks and refresh cache')

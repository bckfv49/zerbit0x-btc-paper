"""Independent Replica Fast paper account on the committed BTC 5m decision stream.

The producer assigns a new rowid on each INSERT OR REPLACE. Read just these
changes, close the read transaction immediately, reconcile by stable signal
ID at startup. No quote sampling, retries of excluded entries, or network.
"""
import json
import math
import os
from pathlib import Path
import signal
import sqlite3
import time

NAMES = {'replicaFast': 'Replica Fast'}
REASONS = ('minute', 'cheap', 'missing', 'cash')
STRATEGY = 'replica-fast-60-10-v1'
DEPOSIT = 4114
SOURCE = Path('/run/market-journal')
LAG = 175


def require(test, message):
    if not test:
        raise ValueError(message)


def encode(v):
    return json.dumps(v, separators=(',', ':'), sort_keys=True, allow_nan=False)


def now_ms():
    return time.time_ns() // 1_000_000


def order_type(model, r):
    big = r['leg'] == 'big'
    small = r['leg'] == 'small'
    order = r['order']
    require((big and order.get('shares') == 50 and order.get('maxPrice') == .46 and not order.get('dollars'))
            or (small and order.get('dollars') == 5 and not order.get('shares')
                and order.get('maxPrice') == .90), 'unexpected order size')
    require(0 <= r['sec'] < 300 and (big or r['sec'] >= 150), 'unexpected signal time')
    require(0 <= r['rate'] <= .1 and abs(r['reserve'] - ((23 if big else 5) * (1+r['rate'])+.0001)) < .000001,
            'unexpected reservation')
    return big


def entry_quote(r):
    levels = r.get('initial')
    if not isinstance(levels,list) or not levels or not isinstance(levels[0],list) or not levels[0]:
        return None
    ask = levels[0][0]
    if type(ask) in (float,int) and math.isfinite(ask) and 0 < ask <= r['order']['maxPrice']:
        return ask
    return None


def excluded(big, sec, ask):
    # The pre-existing signal remains consumed. Never wait for another
    # quote or inspect a price after the 175 ms execution delay.
    if big and sec < 60:
        return 'minute'
    if ask is None:
        return 'missing'
    if not big and ask <= .10:
        return 'cheap'
    return None


def outcome(r, big):
    tr = r.get('control')
    if not tr:
        return 'waiting', r['reserve'], 0, 0, 0
    f = tr.get('fill')
    cost = 0
    if f:
        qty, gross, fee, cost = (f[n] for n in ('qty','gross','fee','cost'))
        require(tr['at'] == r['at'] + LAG and tr['observedAt'] >= tr['at'], 'incorrect execution delay')
        require(all(map(math.isfinite,(qty,gross,fee,cost))) and qty>0 and gross>0 and fee>=0
                and abs(gross+fee-cost)<.00001 and cost<=r['reserve']+.00001
                and gross <= qty*r['order']['maxPrice']+.00001
                and (qty<=50.000001 if big else gross<=5.000001), 'invalid fill')
    if tr.get('resting'):
        require(not r.get('payouts'), 'resting at settlement')
        return 'resting',r['reserve'],cost,0,0
    if not f:
        return 'miss',0,0,0,0
    payouts = r.get('payouts')
    if not payouts:
        return 'open',cost,cost,0,0
    settled = r['settledMs']
    require(type(settled) is int and settled >= (r['start']+300)*1000 and len(payouts)==2
            and all(type(n) is int and 0<=n<=1000000 for n in payouts) and sum(payouts)==1000000,
            'invalid settlement')
    return 'paid',0,cost,qty*payouts[r['side']]/1000000-cost,settled


class Ledger:
    def __init__(self, path, model, config):
        self.model = model
        self.start = config['start']
        require(config['paper'] is True and config['version']==1 and config['deposit']==DEPOSIT
                and config['delayMs']==LAG and config['gate']==STRATEGY and model in NAMES and type(self.start) is int
                and self.start % 300 == 0 and self.start >= config['sourceStart'], 'wrong account')
        self.db = db = sqlite3.connect(path,timeout=2)
        try:
            db.execute('pragma journal_mode=WAL')
            db.execute('pragma synchronous=FULL')
            db.executescript('''
              CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS trades(
                uid TEXT PRIMARY KEY, rev INTEGER NOT NULL, start INTEGER NOT NULL,
                at INTEGER NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL,
                held REAL NOT NULL, spent REAL NOT NULL, pnl REAL NOT NULL,
                settled INTEGER NOT NULL, detail TEXT NOT NULL);
              CREATE INDEX IF NOT EXISTS markets ON trades(start);
            ''')
            lock = encode(dict(config,model=model))
            with db:
                if not db.execute("select 1 from meta where k='config'").fetchone():
                    require(not db.execute("select 1 from trades limit 1").fetchone(), 'missing configuration')
                    db.execute("insert into meta values ('config',?)",(lock,))
                require(db.execute("select v from meta where k='config'").fetchone()[0]==lock,'configuration changed')
        except Exception:
            db.close()
            raise

    def available_at(self, at):
        # Recovery may encounter a settlement already written after this decision.
        # Its proceeds were unavailable to this wallet at decision time.
        delta, = self.db.execute("""SELECT coalesce(sum(CASE
          WHEN state='paid' AND settled<=? THEN pnl
          WHEN state='paid' THEN -spent
          ELSE -held END),0) FROM trades WHERE at<=?""",(at,at)).fetchone()
        return DEPOSIT + delta

    def apply(self, rows):
        with self.db:
            for r in sorted(rows,key=lambda x:(x['at'],x['rev'])):
                if r['model'] != self.model or r['start'] < self.start:
                    continue
                uid,rev,s,at = r['commonId'],r['rev'],r['start'],r['at']
                require(uid and type(rev) is int and rev>0 and s%300==0 and type(at) is int
                        and s*1000 <= at < (s+300)*1000 and r['side'] in (0,1), 'bad signal')
                big = order_type(self.model,r)
                ask = entry_quote(r)
                fingerprint = encode([s,at,ask,r['condition'],r['leg'],r['sec'],r['side'],r['order'],r['rate'],r['reserve']])
                old = self.db.execute('select rev,fingerprint,state from trades where uid=?',(uid,)).fetchone()
                if old:
                    require(old[1]==fingerprint,'changed decision')
                    if rev<=old[0] or old[2] == 'paid' or old[2] in REASONS:
                        continue
                skip = excluded(big,r['sec'],ask)
                if skip:
                    result = (skip,0,0,0,0)
                elif not old and self.available_at(at)+1e-8 < r['reserve']:
                    result = ('cash',0,0,0,0)
                else:
                    result = outcome(r,big)
                detail = {k:r.get(k) for k in ('leg','sec','side','order','reserve','rate','condition')}
                detail['ask'] = ask
                if result[0] not in REASONS:
                    tr = r.get('control') or {}
                    detail.update(tr={k:tr[k] for k in ('at','observedAt','fill','reason','resting') if k in tr},
                                  payouts=r.get('payouts'))
                self.db.execute('insert or replace into trades values(?,?,?,?,?,?,?,?,?,?,?)',
                                (uid,rev,s,at,fingerprint,*result,encode(detail)))
            snapshot = self.snapshot()
        return snapshot

    def snapshot(self):
        points=[[s+300,round(p,7),n] for s,p,n in self.db.execute(
            "select start,sum(pnl),count(*) from trades where state='paid' group by start order by start")]
        counts=dict(self.db.execute("select state,count(*) from trades group by state"))
        held,exposure,pending=self.db.execute("""select coalesce(sum(held),0),
            coalesce(sum(case when state in ('open','resting') then spent else 0 end),0),
            count(case when state in ('open','resting','waiting') then 1 end) from trades""").fetchone()
        balance=round(DEPOSIT+math.fsum(x[1] for x in points),7)
        available=round(balance-held,7)
        require(available>=-.00001,'paper balance underflow')
        skips={k:counts.get(k,0) for k in REASONS}
        return dict(started=self.start*1000,points=points,balance=balance,available=available,
                    open=round(exposure,7),pending=pending,miss=counts.get('miss',0),
                    attempts=sum(counts.values())-sum(skips.values()),blocked=sum(skips.values()),skips=skips)


def read_changes(folder, model, start, cursor):
    uri = (folder/'paper.sqlite').as_uri()+'?mode=ro'
    db = sqlite3.connect(uri,uri=True,timeout=.6)
    try:
        db.execute('pragma query_only=ON')
        db.execute('begin')
        high = db.execute('select coalesce(max(rowid),0) from samples').fetchone()[0]
        if cursor is None or high<cursor:
            q = db.execute('select id,data from samples where id>=? and instr(id,?)>0',
                           (str(start)+':',':'+model+':'))
        else:
            q = db.execute('select id,data from samples where rowid>? and instr(id,?)>0',
                           (cursor,':'+model+':'))
        records=q.fetchall()
    finally:
        db.close()
    out=[]
    for uid,raw in records:
        r=json.loads(raw)
        if r['start']<start:
            continue
        require(r.get('commonId')==uid and r['model']==model,'wrong source row')
        out.append(r)
    return high,out


def run(model):
    directory=Path(os.environ['STATE_DIRECTORY'])
    require(model in NAMES and directory==Path('/var/lib/pulse-fast-combo')
            and os.environ.get('PAPER_ONLY')=='1','paper service only')
    cfg=json.loads(Path('start.json').read_bytes())
    dbfile=directory/'paper.sqlite'
    target=directory/'status.json'
    require(dbfile.exists() or not target.exists(),'missing paper ledger')
    ledger=Ledger(dbfile,model,cfg)
    snapshot=ledger.snapshot()
    cursor=None
    last=0
    stopping=False
    def stop(*args):
        nonlocal stopping
        stopping=True
    signal.signal(signal.SIGTERM,stop)
    signal.signal(signal.SIGINT,stop)
    try:
        while not stopping:
            tick=now_ms()
            status=json.loads((SOURCE/'status.json').read_bytes())
            require(status['paper'] is True and status['common']['start']==cfg['sourceStart'],'source changed')
            try:
                high,changes=read_changes(SOURCE,model,ledger.start,cursor)
                if changes:
                    snapshot=ledger.apply(changes)
            except sqlite3.OperationalError as err:
                if getattr(err,'sqlite_errorcode',0) & 255 not in (sqlite3.SQLITE_BUSY,sqlite3.SQLITE_LOCKED):
                    raise
                # Never advance the cursor on contention.
                time.sleep(.5)
                continue
            cursor=high
            if changes or tick-last>=3950:
                stamp=now_ms()
                healthy=-1000<=stamp-status['time']<15000
                summary=dict(gate=STRATEGY,version=1,paper=True,model=model,name=NAMES[model],deposit=DEPOSIT,now=stamp,
                             connected=healthy,ready=healthy and bool(status.get('ready')),
                             age=status.get('age'),time=status['time'],source='shared',gaps=[],**snapshot)
                tmp=directory/'status.tmp'
                tmp.write_text(encode(summary)+'\n',encoding='utf-8')
                os.replace(tmp,target)
                last=tick
            time.sleep(1)
    finally:
        ledger.db.close()


if __name__=='__main__':
    run('replicaFast')


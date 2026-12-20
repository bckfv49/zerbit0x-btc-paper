"""Forward-only views of Pulse Focus paper orders. No trades, funds or networking."""
import collections
import time
import math
import sqlite3
import json
from pathlib import Path
from heapq import heappop, heappush

NAMES={'rep':'Replica','v3':'V3','repFast':'Replica Fast','v3Fast':'V3 Fast',
       'repG':'Replica + Gravia','v3G':'V3 + Gravia'}
UNIT=1000000
DEPOSIT=4114*UNIT
LIMIT=DEPOSIT//50
DAY=86400000
DB=Path('/var/lib/pulse-focus/paper.sqlite')

def require(ok):
    if not ok:
        raise ValueError('inconsistent risk input')

def simulate(model, records, since, now, cap=LIMIT):
    """Use only the original quote for selection. Old reservations include fees
    and survive until the payout was available. A confirmed miss releases
    at market close. An unresolved order never releases on a timer.
    """
    require(model in NAMES and since%300==0 and 0<cap<=DEPOSIT)
    released=[]
    equity=reserved=prev=0
    history=collections.deque()
    highs=collections.deque()
    points=[];diagnostics=[]
    stats=collections.Counter()
    def settle(t):
        nonlocal equity,reserved,prev
        while released and released[0][0] <= t:
            ts=released[0][0]
            while released and released[0][0]==ts:
                _,amount,net=heappop(released)
                reserved-=amount
                equity+=net
            history.append((ts,equity))
            while highs and highs[-1][1]<=equity:
                highs.pop()
            highs.append((ts,equity))
        while history and history[0][0]<t-DAY:
            prev=history.popleft()[1]
        while highs and highs[0][0]<t-DAY:
            highs.popleft()
        draw=max(prev,highs[0][1] if highs else prev)-equity
        require(0<=reserved and 0<=draw and draw+reserved<=cap)
        return min(cap-draw,DEPOSIT+equity)-reserved
    last=0
    for r in records:
        s=r['start']
        if s<since or r['at']>=now:
            continue
        at=r['at']
        require(s>last and s%300==0 and s*1000<=at<(s+300)*1000)
        last=s
        require(60<=r['sec']<150 and r['leg']==('early' if model.startswith('v3') else 'big')
                and r['side'] in (0,1) and r['order'].get('shares')==50 and r['order']['maxPrice']==.46
                and 0<=r['rate']<=.10 and .1<r['ask']<=.46)
        floor,ceiling=(.2,.46) if model.startswith('v3') else (.3,.4)
        if not floor<r['ask']<=ceiling:
            stats['band']+=1
            continue
        # The maximum fee-inclusive cost for these orders is at the limit.
        amount=math.ceil(50*(.46+r['rate']*.46*.54)*UNIT)+100
        if amount>settle(at):
            stats['limit']+=1
            continue
        reserved+=amount
        stats['attempts']+=1
        # Never inspect the fill of a rejected order.
        tr=r.get('tr')
        if tr and tr.get('prints') and at>=now-480000:
            diagnostics.append((r,tr))
        if not tr or tr.get('resting'):
            stats['pending']+=1
            stats['open']+=((tr or {}).get('fill') or {}).get('cost',0)
            continue
        f=tr.get('fill')
        if not f:
            stats['miss']+=1
            heappush(released,(max((s+300)*1000,tr.get('observedAt') or 0),amount,0))
            continue
        require(tr['at']==at+175 and tr['observedAt']>=tr['at'] and 0<f['qty']<=50.000001 and
                0<f['cost']<=amount/UNIT and f['fee']>=0 and abs(f['gross']+f['fee']-f['cost'])<1e-5)
        if not r.get('payouts') or (r.get('settledMs') or 0)>now:
            stats['pending']+=1
            stats['open']+=f['cost']
            continue
        ts=r['settledMs']
        payout=r['payouts']
        require(type(ts)==int and ts>=(s+300)*1000 and len(payout)==2
                and all(type(v)==int and v>=0 for v in payout) and sum(payout)==UNIT)
        net=f['qty']*payout[r['side']]/UNIT-f['cost']
        heappush(released,(ts,amount,math.floor(net*UNIT)))
        points.append([s+300,round(net,7),1])
    left=settle(now)
    return dict(_impact=diagnostics,points=points,attempts=stats['attempts'],blocked=stats['band']+stats['limit'],
                skips=dict(band=stats['band'],limit=stats['limit']),open=round(stats['open'],6),
                pending=stats['pending'],miss=stats['miss'],reserved=reserved/UNIT,
                headroom=left/UNIT,balance=round(4114+math.fsum(r[1] for r in points),7))

def read_risk(accounts,info,since,path=DB):
    require(type(since)==int and since>=info['start'] and since%300==0)
    stamp=info['now']
    result={}
    db=sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True,timeout=1)
    try:
        db.execute('pragma query_only=ON')
        db.execute('begin')
        for model,name in NAMES.items():
            parent=accounts['focus|'+name]
            rows=db.execute("select detail from trades where model=? and start>=? and state!='excluded' order by start",(model,since))
            items=[json.loads(d) for d, in rows]
            # Do not publish a child that already contains a newer settlement than its parent.
            known={x[0]:x[1] for x in parent['points'] if x[0]>since}
            child=simulate(model,items,since,stamp)
            for t,v,_ in child['points']:
                if t not in known:
                    raise PendingSnapshot('settlement missing from parent')
                require(abs(known[t]-v)<1e-6)
            link={k:parent[k] for k in ('connected','time','source','gaps','age','ready')}
            link['gaps']=[r for r in link['gaps'] if r[1]>since]
            result['risk|'+name]=dict(**link,**child,started=since*1000)
    finally:
        db.close()
    return result,dict(start=since,now=stamp,cap=LIMIT/UNIT)


class PendingSnapshot(ValueError):
    """The journal can commit just before the parent publishes its status."""


def read_synced(accounts, info, since, refresh, path=DB, pause=time.sleep):
    """Read status and protected variants as one generation. No locks while waiting."""
    parents, current, updated = accounts, info, {}
    for attempt in range(11):
        try:
            extra, meta = read_risk(parents, current, since, path)
            return extra, meta, updated, current
        except PendingSnapshot:
            if attempt == 10:
                raise
            pause(.5)
            fresh, stamp = refresh()
            require(stamp['start'] == info['start'] and stamp['now'] >= current['now'])
            parents, current, updated = fresh, stamp, fresh

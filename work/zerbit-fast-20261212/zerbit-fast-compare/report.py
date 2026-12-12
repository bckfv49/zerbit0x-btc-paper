"""Read the four paper ledgers. All clocks are Unix milliseconds unless specified."""
import csv
import json
import sqlite3
import time
from pathlib import Path
from statistics import median
from math import ceil

now = int(time.time()*1000)
names = ['replica','fast-replica','latency-v3','fast-v3']
base = {n:Path('/var/lib/zerbit-'+n) for n in names}
states = {n:json.loads((base[n]/'status.json').read_text()) for n in names}
start = ceil(max(s['started'] for s in states.values())/300000)*300
end = min(s['ends'] for s in states.values())//300000*300
cutoff = min(end,now//300000*300)

def summary(vals):
    if not vals:
        return {'n':0}
    a=sorted(vals)
    return dict(n=len(a),p50=median(a),p95=a[ceil(len(a)*.95)-1],min=a[0],max=a[-1])

def read(n):
    key = 'trade' if 'replica' in n else '175'
    db = sqlite3.connect((base[n]/'paper.sqlite').as_uri()+'?mode=ro', uri=True)
    data = [json.loads(r[0]) for r in db.execute('SELECT data FROM samples')]
    db.close()
    out=[]
    for row in data:
        if not start<=row['start']<end:
            continue
        entry=row.get(key) or {}
        fill=entry.get('fill')
        if not fill:
            continue
        at=entry['at']
        if entry.get('takerQty')==0 and entry.get('prints'):
            at=entry['prints'][0]['t']
        payout=row.get('payouts')
        pnl=None if payout is None else fill['qty']*payout[row['side']]/1e6-fill['cost']
        out.append(dict(window=row['start'],direction=['Up','Down'][row['side']],
                        order='50 shares' if row['order'].get('shares') else '$5',
                        qty=fill['qty'],price=fill['price'],cost=fill['cost'],at=row['at'],
                        feedLag=row['spotLag'],fillAt=at,pnl=pnl))
    return sorted(out,key=lambda r:r['at'])

rows={n:read(n) for n in names}
# Pending settlements must not inflate or depress only one account.
cutoff=min([cutoff]+[r['window'] for a in rows.values() for r in a if r['pnl'] is None])
def totals(a):
    selected=[r for r in a if r['window']<cutoff]
    windows={}
    for r in selected:
        windows[r['window']]=windows.get(r['window'],0)+r['pnl']
    peak=balance=4114
    dd=0
    for w in sorted(windows):
        balance+=windows[w]
        peak=max(peak,balance)
        dd=max(dd,peak-balance)
    return dict(count=len(selected),balance=round(balance,5),pnl=round(balance-4114,5),
                maxDD=round(dd,5),pendingComparison=len(a)-len(selected),
                feedLag=summary([r['feedLag'] for r in a]),
                decisionToFill=summary([r['fillAt']-r['at'] for r in a]))
def compare(slow,fast):
    # First trade received in each active second against the corresponding candle.
    def timing(n):
        with (base[n]/'timing.csv').open() as f:
            return [(int(a[0]),int(a[1])) for a in csv.reader(f)
                    if len(a)>=3 and start*1000 <= int(a[0]) <= end*1000]
    candles=dict(timing(slow))
    trades=timing(fast)
    diffs=[candles[(t//1000+1)*1000]-rx for t,rx in trades if (t//1000+1)*1000 in candles]
    pairs=[]
    used=set()
    for f in rows[fast]:
        candidates=[(abs(s['at']-f['at']),i) for i,s in enumerate(rows[slow])
                    if i not in used and abs(s['at']-f['at'])<=3000 and
                    all(f[k]==s[k] for k in ['window','direction','order'])]
        if candidates:
            _,i=min(candidates)
            used.add(i)
            s=rows[slow][i]
            pairs.append(dict(window=f['window'],direction=f['direction'],order=f['order'],
                   signalLead=s['at']-f['at'],fillLead=s['fillAt']-f['fillAt'],
                   priceSaved=round(s['price']-f['price'],6),
                   pnlDelta=round(f['pnl']-s['pnl'],6) if f['window']<cutoff else None))
    matched=[p for p in pairs if p['window']<cutoff]
    matched_gain=sum(p['pnlDelta'] for p in matched)
    a,b=totals(rows[slow]),totals(rows[fast])
    delta=b['pnl']-a['pnl']
    return dict(fastMinusControlPnL=round(delta,5),fastMinusControlDD=round(b['maxDD']-a['maxDD'],5),
                matchedSettled=len(matched),matchedDelta=round(matched_gain,5),
                unmatchedDelta=round(delta-matched_gain,5),
                matchedFaster=sum(p['fillLead']>0 for p in pairs),
                matchedCheaper=sum(p['priceSaved']>0 for p in pairs),
                matchedSamePrice=sum(p['priceSaved']==0 for p in pairs),
                firstTickLead=summary(diffs),tickLag=summary([r-t for t,r in trades]),
                candleLag=summary([r-t for t,r in candles.items()]),
                entryLead=summary([p['fillLead'] for p in pairs]),pairs=pairs)

report=dict(now=now,start=start,end=end,settledUntil=cutoff,totals={n:totals(a) for n,a in rows.items()},
            replica=compare('replica','fast-replica'),v3=compare('latency-v3','fast-v3'),entries=rows)
out=Path('/var/lib/zerbit-fast-compare')
temp=out/'comparison.tmp'
temp.write_text(json.dumps(report,indent=2))
temp.replace(out/'comparison.json')
if now>=end*1000 and not any(v['pendingComparison'] for v in report['totals'].values()):
    (out/'complete').touch()

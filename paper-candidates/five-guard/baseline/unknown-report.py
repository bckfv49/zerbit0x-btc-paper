"""Print reason-level CSV by default or exactly one row per model with --summary."""
import argparse,csv,json,math,sys
from pathlib import Path
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--summary',action='store_true')
parser.add_argument('files',nargs='+',type=Path)
args=parser.parse_args()
sys.stdout.reconfigure(encoding='utf-8')
w=csv.writer(sys.stdout,lineterminator='\n')
fields=['count','held','sellShares','oldestAgeMs','youngestAgeMs','oldestOrderAgeMs','undated']
columns=['unknown','cash_usd','sell_shares','balance_usd','pct_balance','alert'] if args.summary else ['reason',*fields]
w.writerow(['as_of_ms','account',*columns,'source'])
def number(v):
    return type(v) in (float,int) and math.isfinite(v)
seen=set()
for file in args.files:
    doc=json.loads(file.read_text(encoding="utf-8-sig"))
    kind='synthetic' if doc.get('synthetic') else 'snapshot'
    for k,s in doc['accounts'].items():
        if k in seen: raise ValueError('more than one snapshot for '+k)
        seen.add(k)
        groups=s.get('unknownByReason')
        n=s.get('unknown')
        head=[doc.get('now',s.get('time')),k]
        balance=s.get('balance')
        if groups is None:
            row=[n,None,None,balance,None,'ALERT' if n else 'unavailable'] if args.summary else ['unavailable',n,None,None,None,None,None,None]
            w.writerow([*head,*row,kind])
            continue
        if type(n) is not int or n<0 or any(type(g['count']) is not int or g['count']<=0 for g in groups.values()) or sum(g['count'] for g in groups.values())!=n:
            raise ValueError('unknown count mismatch for '+k)
        if args.summary:
            def total(field):
                vals=[g[field] for g in groups.values()]
                if any(not number(v) or v<0 for v in vals): raise ValueError('invalid exposure for '+k)
                return round(sum(vals),8)
            cash,shares=total('held'),total('sellShares')
            pct=100*cash/balance if number(balance) and balance>0 else None
            if 'unknownExposure' in s:
                e=s['unknownExposure']
                if e['alert'] is not bool(n) or any(
                    not (e[key] is None if v is None else number(e[key]) and abs(v-e[key])<1e-7)
                    for key,v in [('cash',cash),('sellShares',shares),('pct',pct)]):
                    raise ValueError('exposure mismatch for '+k)
            w.writerow([*head,n,cash,shares,balance,None if pct is None else round(pct,8),'ALERT' if n else 'OK',kind])
            continue
        if not groups:w.writerow([*head,'none',0,0,0,None,None,None,0,kind])
        for why,g in sorted(groups.items()):w.writerow([*head,why,*[g[x] for x in fields],kind])

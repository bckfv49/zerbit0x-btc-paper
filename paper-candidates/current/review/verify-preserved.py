"""Read-only comparison of a pre-upgrade backup and running paper ledgers."""
import json, sqlite3, sys, math
from pathlib import Path
from collections import Counter

prefix = 'zerbit-'
ordinary = 'replica fast-replica gravia-replica latency-v3 fast-v3 gravia-v3 late'.split()
files = {name:['paper'] for name in ordinary + ['competition','down','vega-paper']}
files['replica-twap'] = ['confirmed','retry']
late = dict(base='lateControl',plain5='late5',plain6='late6',gravia5='lateGravia5',gravia6='lateGravia6')
scenarios = ['control','queue','half','thin','slowHalf']

def postings(name, r):
    masks=r.get('cashSkips',[])
    if name=='competition':
        for model in r['accounts']:
            for key in scenarios:
                wallet=model+'/'+key
                if wallet not in masks:
                    yield wallet,r.get(key)
    elif name=='late':
        for key,model in late.items():
            if model not in masks:
                yield model,r.get(key if r['leg']=='late' else 'trade')
    else:
        yield name,r.get('175' if 'v3' in name else 'trade')

def cash(rows,name):
    out=Counter()
    for r in rows:
        for wallet,tr in postings(name,r):
            out[wallet]+=0
            f=(tr or {}).get('fill')
            if f:
                out[wallet]-=f['cost']
                if r.get('payouts'):
                    out[wallet]+=r['payouts'][r['side']]*f['qty']/1e6
    return out

def load(folder):
    db=sqlite3.connect(folder.resolve().as_uri()+'?mode=ro',uri=True)
    try:
        db.execute('BEGIN')
        if db.execute('PRAGMA quick_check').fetchone()[0]!='ok':
            raise ValueError('integrity '+folder.name)
        state=json.loads(db.execute('SELECT data FROM meta WHERE id=1').fetchone()[0])
        if not state['paper']:raise ValueError('not paper')
        rows={k:json.loads(data) for k,data in db.execute('SELECT id,data FROM samples')}
        return state,rows
    finally:
        db.close()

def validate(before, current):
    count=wallets=settlements=0
    outcomes={}
    for name in files:
        for account in files[name]:
            sub=Path(prefix+name)/(account+'.sqlite')
            meta,old=load(before/sub)
            state,new=load(current/sub)
            if meta['started']!=state['started'] or meta['version']!=state['version']:
                raise ValueError('account reinitialized '+name)
            if name=='competition' and meta['common']['start']!=state['common']['start']:
                raise ValueError('different shared start')
            for k,r in old.items():
                actual=new[k]
                if not r.get('payouts') and actual.get('payouts'):
                    if sum(actual['payouts'])!=1000000 or actual['settledMs']<r['at']:
                        raise ValueError('invalid payout')
                    r.update(payouts=actual['payouts'],settledMs=actual['settledMs'])
                    if outcomes.setdefault(r['condition'],actual['payouts'])!=actual['payouts']:
                        raise ValueError('conflicting payouts across accounts')
                    if r.get('commonId'):
                        # The common feed versions each write, including settlement.
                        if not isinstance(actual.get('rev'),int) or actual['rev']<=r['rev']:
                            raise ValueError('missing settlement revision '+name)
                        r['rev']=actual['rev']
                    settlements+=1
                if r!=actual:raise ValueError('unexpected historical change '+name+' '+k)
            prior=cash(old.values(),name)
            final=cash((new[k] for k in old),name)
            if final.keys()!=prior.keys() or any(not math.isclose(prior[k],final[k],abs_tol=1e-6,rel_tol=0) for k in prior):
                raise ValueError('balance mismatch '+name)
            count+=len(old);wallets+=len(prior)
            print(name,account,len(old),'preserved,',len(new)-len(old),'new')
    print(count,'rows,',wallets,'balances checked after',settlements,'settlements')

if __name__=='__main__':
    validate(Path(sys.argv[1]),Path(sys.argv[2]) if len(sys.argv)>2 else Path('/var/lib'))

"""Dashboard only. All timestamps below are seconds, keyed by market open."""
from collections import defaultdict, Counter

def wallet_entries(grouped, first, until):
    by_leg = {}
    for slug, rows in grouped.items():
        market=int(slug.rsplit('-',1)[1])
        if not first<=market<until:continue
        for r in rows:
            if r['side']!='BUY':continue
            t=int(r['timestamp'])-market
            if not (0<=t<300):raise ValueError('wallet time outside market')
            side=r['outcome_index']
            if side not in (0,1):raise ValueError('wallet side')
            gross=r['price']*r['size']
            small=t>=150 and abs(gross-5)<.0002 and abs(r['size']-50)>.0001
            extra=t>=150 and abs(gross-6)<.0002 and r['size']>50.0001
            leg='small' if small else 'extra' if extra else 'big'
            key=(market,side,leg,r['transaction_hash'] if small or extra else '')
            by_leg[key]=min(t,by_leg.get(key,t))
    return sorted([m,side,leg,t] for (m,side,leg,_),t in by_leg.items())

def hits(a,b):
    # Ordered one-to-one pairing maximizes the count for a fixed time tolerance.
    a,b=sorted(a),sorted(b)
    i=j=count=0
    while i<len(a) and j<len(b):
        delta=a[i]-b[j]
        if delta < -5:i+=1
        elif delta > 5:j+=1
        else:
            i+=1
            j+=1
            count+=1
    return count

def compare(accounts, logs, wallet):
    names=('Replica Near','Replica')
    start=accounts[names[0]]['started']//1000
    assert start%300==0
    through=min(accounts[n]['time']//300000*300 for n in names)
    for name in names:
        through=min(through,logs[name]['pending'])
    result=dict(start=start,through=through,until=None,points=[])
    if not wallet or wallet.get('first')!=start:return result
    ref=accounts['zerbit0x']
    until=min(through,ref['coveredTo'])
    if ref['coveredFrom']>start:return result
    result['until']=until
    real=defaultdict(list)
    totals=Counter()
    for m,side,leg,t in wallet['rows']:
        if start<=m<until:
            real[m,side,leg].append(t)
            totals[m]+=1
    matches=[]
    for name in names:
        simulated=defaultdict(list)
        count=Counter()
        for m,side,leg,t in logs[name]['fills']:
            if start<=m<until:
                simulated[m,side,leg].append(t)
                count[m]+=1
        expected={t-300:k for t,p,k in accounts[name]['points'] if start<t<=until}
        if dict(count)!=expected:raise ValueError('simulated count mismatch')
        matched=Counter()
        for key,ts in simulated.items():
            if key in real:matched[key[0]]+=hits(ts,real[key])
        matches.append(matched)
    result['points']=[[m+300,totals[m],matches[0][m],matches[1][m]] for m in sorted(totals)]
    return result

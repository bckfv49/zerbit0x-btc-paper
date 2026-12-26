import collections,concurrent.futures,json,os,re,time,urllib.request,urllib.parse
from pathlib import Path
CACHE=Path('/var/cache/pulse-dashboard')
START=1797033600
WALLETS={'zerbit0x':'0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe','vega7':'0x6ba25c9f2fe6e9e5dd47983b629c00cd59958d0e'}
def get(host,path,params):
    url='https://'+host+path+'?'+urllib.parse.urlencode(params,doseq=True)
    with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'Pulse/1.0'}),timeout=20) as response:
        return json.load(response)
def activity(wallet,start,end):
    params=dict(user=wallet,start=start,end=end,limit=500,type='TRADE')
    rows=[]
    while True:
        page=get('data-api.polymarket.com','/v2/activity',params)
        rows.extend(page['data'])
        cursor=page['pagination'].get('next_cursor')
        if not cursor: return rows
        if cursor==params.get('cursor'): raise ValueError('repeated cursor')
        params['cursor']=cursor
def write(name,data):
    target=CACHE/name
    temporary=target.with_suffix('.tmp')
    temporary.write_text(json.dumps(data))
    os.replace(temporary,target)
def load(name,default):
    try:return json.loads((CACHE/name).read_text())
    except FileNotFoundError:return default
def resolutions(slugs):
    markets=get('gamma-api.polymarket.com','/markets',{'slug':slugs,'closed':'true','limit':len(slugs)})
    resolved={}
    for m in markets:
        outcomes=json.loads(m['outcomes'])
        prices=list(map(float,json.loads(m['outcomePrices'])))
        if sorted(prices)==[0,1] and outcomes==['Up','Down'] and 'resolved' in (m.get('resolutionStatus'),m.get('umaResolutionStatus')):
            resolved[m['slug']]=prices
    return resolved
def main():
    cutoff=int(time.time())//300*300-600
    outcomes=load('outcomes.json',{})
    output={}
    for name,wallet in WALLETS.items():
        rows=[]
        for start in range(START,cutoff,86400):
            end=min(start+86400,cutoff)-1
            cache=f'{name}-{start}.json'
            day=load(cache,None)
            if day is None:
                day=[r for r in activity(wallet,start,end) if re.fullmatch(r'btc-updown-5m-\d+',r['slug'])]
                if end==start+86399:write(cache,day)
            rows.extend(day)
        grouped=collections.defaultdict(list)
        for r in rows:grouped[r['slug']].append(r)
        missing=list(set(grouped)-outcomes.keys())
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            for resolved in pool.map(resolutions,[missing[i:i+35] for i in range(0,len(missing),35)]):
                outcomes.update(resolved)
        write('outcomes.json',outcomes)
        end=min([cutoff]+[int(s.rsplit('-',1)[1]) for s in missing if s not in outcomes])
        points=[]
        for slug,group in sorted(grouped.items()):
            close=int(slug.rsplit('-',1)[1])+300
            if close>end:continue
            if any(r['side'] not in ('BUY','SELL') for r in group):raise ValueError(f'Unsupported activity pattern {slug}')
            profit=sum((1 if r['side']=='BUY' else -1)*(outcomes[slug][r['outcome_index']]*r['size']-r['usdc_size']) for r in group)
            points.append([close,round(profit,7),len(group)])
        output[name]=dict(points=points,coveredFrom=START,coveredTo=end,external=True,open=None,time=int(time.time()*1000))
        if name=='zerbit0x':
            try:
                from near_compare import wallet_entries
                status=json.loads(Path('/var/lib/zerbit-replica-near/status.json').read_text())
                first=status['started']//1000
                output[name]['nearEntries']=dict(first=first,rows=wallet_entries(grouped,first,end))
            except Exception as error:
                print('near entries unavailable',type(error).__name__,flush=True)
        print(name,len(rows),len(points),'unresolved',len([s for s in missing if s not in outcomes]),'through',end,flush=True)
    write('wallets.json',output)
if __name__=='__main__':main()

"""Passive prints only. Observe independent, timestamped L2 quotes, no order changes."""
from pathlib import Path
from datetime import datetime
import sqlite3,json,bisect,math,hashlib,time
from contextlib import closing
ROOT=Path('/var/lib')
CACHE=Path('/var/cache/pulse-dashboard/maker-impact-v1.sqlite')
EXPERIMENTS={'paper-filter-maker':'legacy|Maker · 46¢','article-shadow':'legacy|Отмена по дисбалансу','paper':'legacy|Гибрид'}
def clock(r):return int(datetime.fromisoformat(r.replace('Z','+00:00')).timestamp()*1000)
def prints(signature,row,tr,first):
    for j,p in enumerate(tr.get('prints') or ()):
        t=p.get('t',p.get('time'))
        n=p.get('n')
        if not (t and n and n>0 and t>=first):continue
        side=row['side']
        price=row.get('order',{}).get('maxPrice',.46)
        if side in (0,1) and 0<price<1 and math.isfinite(n):
            yield (signature,t,row['start'],side,price,n,str(row['at'])+'/'+str(j))
def legacy(root,first):
    for svc,tag in EXPERIMENTS.items():
        path=root/('zerbit-'+svc)/'journal.jsonl'
        if not path.is_file():continue
        with path.open('rb') as f:
            pos=max(0,path.stat().st_size-524288)
            f.seek(pos)
            if pos:f.readline()
            for l in f:
                if b'"type":"fill"' not in l or b'"kind":"maker"' not in l or not l.endswith(b'\n'):continue
                x=json.loads(l)
                if x['side'] not in ('Up','Down'):continue
                ms=clock((x.get('timing') or {}).get('exchangeEventAt') or x['time'])
                if ms>=first:yield (tag,ms,int(x['market'].split('-')[-1]),int(x['side']=='Down'),x['price'],x['shares'],str(x['seq']))
def followers(root,first,inputs):
    # Mirror accounts store the accepted order ID even where the partial print list is omitted.
    short={'rep':'Replica','repFast':'Replica Fast','repG':'Replica + Gravia'}
    for service in ('pulse-focus','pulse-five'):
        path=root/service/'paper.sqlite'
        if not path.is_file():continue
        with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.25))as db:
            for model,d in db.execute("select model,detail from trades where at>=? and spent>0",(first-7000,)):
                if service=='pulse-five':
                    if model!='clean':continue
                    tag='five|Replica Fast · фильтр 10¢'
                elif model in short:tag='focus|'+short[model]
                else:continue
                row=json.loads(d)
                yield from prints(tag,row,row.get('tr')or{},first)
    for service,base in [('replica','Replica'),('replicaFast','Replica Fast'),('replicaGravia','Replica + Gravia')]:
        path=root/('pulse-minute-'+service)/'paper.sqlite'
        if not path.is_file():continue
        with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.25)) as db:
            for at,d in db.execute("select at,detail from trades where at>=? and spent>0",(first-7000,)):
                row=json.loads(d)
                if row['leg']!='big':continue
                for item in inputs:
                    if item[0]==base and item[6].split('/')[0]==str(at) and item[3]==row['side']:
                        yield ('m60|'+base,*item[1:])
                        if base=='Replica Fast':yield ('mix|60 с + 10¢',*item[1:])
def stats(db,tag,first):
    out={}
    for h in (5,15,30):
        n,miss,vol,mark,move,bad=db.execute('''select count(z),count(*)-count(z),
           coalesce(sum(case when z is not null then n end),0),
           100*sum(n*(z-price))/sum(case when z is not null then n end),
           100*sum(n*(z-mid))/sum(case when z is not null and mid is not null then n end),
           100.*sum(case when z<mid-1e-8 then n else 0 end)/sum(case when z is not null and mid is not null then n end)
           from marks where model=? and h=? and done=1''',(tag,h)).fetchone()
        out[h]=dict(n=n,miss=miss,vol=vol,mark=mark,move=move,bad=bad)
    return {'from':first,'marks':out}
def update(accounts,s,observations,root=ROOT,path=CACHE):
    now=int(time.time()*1000)
    quotes=json.loads((root/'pulse-ab/quotes.json').read_bytes())
    stamps=[z[0]for z in quotes]
    def mid(t,start,side,at_fill=False):
        if not stamps:return None
        if at_fill:
            j=bisect.bisect_right(stamps,t)-1
            if j<0 or t-stamps[j]>500:return None
            rx,k,p,source,received=quotes[j]
            if k!=start or t-min(source,received)>500:return None
            return 1-p if side else p
        i=bisect.bisect_left(stamps,t)
        while i<len(stamps) and stamps[i]<=t+500:
            rx,k,p,source,received=quotes[i]
            if k==start and t<=min(source,received)<=rx:return 1-p if side else p
            i+=1
        return None
    with closing(sqlite3.connect(path,timeout=1))as db,db:
        db.execute('create table if not exists config(first int)')
        db.execute('''create table if not exists marks(model text, uid text, ms int,market int,side int,price real,n real,mid real,h int,done int,z real,
            primary key(model,uid,ms,h))''')
        db.execute('create index if not exists todo on marks(done,ms)')
        cf=db.execute('select first from config limit 1').fetchone()
        if cf:first=cf[0]
        else:
            first=max(s['start']*1000,stamps[0] if stamps else now)
            db.execute('insert into config values(?)',(first,))
        recent=max(first,now-480000)
        ev=list(observations)
        ev.extend(legacy(root,recent))
        ev.extend(followers(root,recent,observations))
        for tag,t,k,side,price,n,uid in ev:
            if t<first or t>now or not (k*1000<=t<(k+300)*1000):continue
            u=mid(t,k,side,True)
            for h in (5,15,30):
                db.execute('insert or ignore into marks values(?,?,?,?,?,?,?,?,?,0,null)',(tag,uid,t,k,side,price,n,u,h))
        due=db.execute('select rowid,ms,market,side,h from marks where done=0').fetchall()
        for rid,t,k,side,h in due:
            target=t+h*1000
            if target>now:continue
            m=mid(target,k,side)
            if m is None and target+5000>now:continue
            db.execute('update marks set done=1,z=? where rowid=?',(m,rid))
        tags=set(i[0]for i in db.execute('select distinct model from marks'))|set(EXPERIMENTS.values())
        for name in tags:
            if name in accounts and 'quality'not in accounts[name]:
                accounts[name]['quality']=stats(db,name,first)
        return dict(start=first,models=len(tags),quotes=len(quotes),total=db.execute('select count(*) from marks where h=5').fetchone()[0])


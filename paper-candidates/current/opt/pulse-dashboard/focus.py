"""Sanity check the independent strategy process without touching source records."""
from pathlib import Path
import math,json
NAMES=('Replica','V3','Replica Fast','V3 Fast','Replica + Gravia','V3 + Gravia')
def read_focus(path=Path('/var/lib/pulse-focus/status.json')):
    def verify(ok):
        if not ok: raise ValueError('inconsistent paper snapshot')
    def invalid(_):raise ValueError('nonfinite')
    f=json.loads(path.read_bytes(),parse_constant=invalid)
    s=f['start']
    verify(f['version']==1 and f['paper'] is True and type(s)==int and s%300==0)
    out={}
    for name in NAMES:
        k='focus|'+name
        a=f['accounts'][k]
        verify(a['started']==s*1000 and a['open']>=0 and a['available']>=0 and a['pending']>=0)
        verify(sum(a['skips'].values())==a['blocked'] and type(a['connected'])==bool)
        last=s;net=0
        for t,gain,n in a['points']:
            verify(type(t)==int and last<t<=f['now']/1000 and t%300==0 and math.isfinite(gain) and n==1)
            last=t;net+=gain
        verify(abs(4114+net-a['balance'])<.0001 and a['available']<=a['balance']+.00001)
        out[k]=a
    return out,dict(start=s,now=f['now'])


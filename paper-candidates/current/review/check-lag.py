from pathlib import Path
import tempfile, sys, json
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
from lag_history import snapshot, WEEK
with tempfile.TemporaryDirectory() as d:
    source=Path(d)/'frames'
    store=Path(d)/'history'
    t=1797931500
    assert snapshot(source,store,t) is None
    def put(rows):
        source.write_text(json.dumps(dict(v=1,rows=rows)),encoding='utf-8')
    def item(ts,v=1,m=11,s=4):
        return [ts,1,-3,s,12,2,0,70,100,10,v,m,[['pulse-five',8],['bad/path',90]]]
    put([item(t-30),item(t-20,1000),item(t-10,23,1200),item(t,0.5)])
    res=snapshot(source,store,t)
    assert len(res['rows'])==3 and len(res['spikes'])==2
    assert res['spikes'][0]==[t-20,'local',1000,11,4,[['pulse-five',8]],12,2,0,10]
    assert res['spikes'][1][1]=='exchange'
    assert snapshot(source,store,t)==res
    put([item(t,2,9,1900),item(t+10,1000,2000),
         [t+20,None,None,19,None,0,0,None,0,10,None,None,[]]])
    res=snapshot(source,store,t+20)
    assert [s[1] for s in res['spikes']]==['local','exchange','stall','mixed','gap']
    source.write_text('{',encoding='utf-8')
    assert snapshot(source,store,t+20)==res
    old=snapshot(source,store,t+24000)
    assert sum(r[8] for r in old['rows'])==500
    assert not snapshot(source,store,t+WEEK+22)['rows']
print('PASS lag history, p90, ordering, spikes, no data, deduplication and retention')


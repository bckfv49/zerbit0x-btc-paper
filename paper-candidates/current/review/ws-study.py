"""Offline or VPS. Summarize paired trials, stratifying placebo, order and feature flag."""
import collections
import json
import statistics
import sys
import time
from pathlib import Path

def collect(folder,since):
    failures=0
    slots={}
    for file in sorted(folder.glob('pairs-????-??-??.jsonl')):
        with file.open(encoding='utf-8') as fp:
            for line in fp:
                try:
                    row=json.loads(line)
                except json.JSONDecodeError:
                    failures+=1
                    continue
                if row.get('until',0)<since:continue
                if 'lanes' not in row:
                    failures+=1
                    continue
                slots[row['slot']]=row
    return list(slots.values()), failures

def summarize(rows):
    def median(values):
        numbers=[x for x in values if x is not None]
        return round(statistics.median(numbers),2) if numbers else None
    def lane(i):
        entries=[r['lanes'][i] for r in rows]
        return dict(client=entries[0]['client'],messages=sum(x['messages'] for x in entries),
            readyPct=round(sum(x['fresh'] for x in entries)*100/max(1,sum(r['checks'] for r in rows)),2),
            lagMs={k:median(x['lag'][k] for x in entries) for k in ('p50','p95','p99')},
            ageMs={k:median(x['age'][k] for x in entries) for k in ('p50','p95','p99')},
            closures=sum(sum(x['closes'].values()) for x in entries),
            gaps=sum(x['gaps'] for x in entries),errors=sum(x['errors'] for x in entries),
            downtimeMs=sum(x['downtimeMs'] for x in entries))
    return dict(trials=len(rows),seconds=round(sum(r['until']-r['from'] for r in rows)/1000,1),
        matched=sum(r['bMinusA']['n'] for r in rows),
        droppedPairKeys=sum(sum(r['evicted']) for r in rows),
        medianOfTrialMediansMs=median(r['bMinusA']['p50'] for r in rows),
        a=lane(0),b=lane(1))

if __name__=='__main__':
    folder=Path(sys.argv[1]) if len(sys.argv)>1 else Path('/var/lib/zerbit-ws-study')
    hours=float(sys.argv[2]) if len(sys.argv)>2 else 24.
    rows,failures=collect(folder,(time.time()-hours*3600)*1000)
    groups=collections.defaultdict(list)
    for r in rows:
        mode='AA' if r['control'] else 'AB'
        groups[mode].append(r)
        groups[mode+' custom='+str(r['custom'])+' first='+str(r['first'])].append(r)
    print(json.dumps(dict(failed=failures,groups={k:summarize(v) for k,v in groups.items()}),indent=2))

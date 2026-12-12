import json,time,pathlib
p=pathlib.Path('/var/lib/zerbit-gravia-twap/twap60.jsonl')
a=[json.loads(l) for l in p.read_text().splitlines()[-40:] if l.endswith('}')] if p.exists() else []
b=[r for r in a if r.get('event')=='price' and 0<=time.time()*1000-r['observed_at_ms']<10000]
print('TWAP OK' if len(b)>=2 else 'TWAP NOT CONFIRMED')

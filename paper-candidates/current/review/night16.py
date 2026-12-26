"""Reproduce the night table on local, minimized paper records. No network calls."""
import gzip
import json
from pathlib import Path
import sys
root = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'opt/pulse-dashboard'))
from guard import simulate

with gzip.open(root/'review'/'night16.json.gz', 'rt', encoding='utf-8') as file:
    dataset = json.load(file)
def replay(name, rows, mode):
    points = simulate([(r,'control') for r in rows],mode,dataset['cutoff'])['points']
    balance=peak=drawdown=0
    count=0
    for _,v,n in points:
        count += n
        balance += v
        peak=max(peak,balance)
        drawdown=max(drawdown,peak-balance)
    return [count,round(balance,2),round(drawdown,2)]
for name,rows in dataset['rows'].items():
    results = {}
    for mode,expected in dataset['expected'][name].items():
        result = replay(name,rows,mode)
        if expected != result:
            raise RuntimeError(f'{name} {mode} expected {expected}, actual {result}')
        results[mode]=result
    print(name,results)
print('All 15 overnight comparisons reproduced. Values are [fills, net PnL, drawdown].')

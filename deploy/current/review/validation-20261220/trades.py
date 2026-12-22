"""Rebuild archived trade evidence independently of old SELL-only book packs."""
from pathlib import Path
import json, os, sys
import pyarrow.parquet as pq
import pyarrow as pa

def extract(dd):
    root=Path(os.environ['PULSE_WORK'])
    data=root/('pulse-holdout20/fresh' if int(dd)<=14 else 'zerbit-signal/aug')
    file=data/f'2026-08-{dd}-trades.parquet'
    out=Path(os.environ['PULSE_REPLAY_OUTPUT'])
    out.mkdir(exist_ok=True,parents=True)
    by={}
    for b in pq.ParquetFile(file).iter_batches(batch_size=50000,columns=['market_slug','timestamp','outcome','price','size','side']):
        cols=[col.to_pylist() if i!=1 else col.cast(pa.int64()).to_pylist() for i,col in enumerate(b.columns)]
        for slug,t,token,p,q,side in zip(*cols):
            if side not in ('SELL','BUY') or token not in ('yes','no') or not (0<p<1 and q>0):continue
            if (p if side=='SELL' else round(1-p,6))>.46:continue
            k=int(slug.split('-')[-1])
            by.setdefault(k,[]).append([t//1000,token,p,q,side])
    for rows in by.values():rows.sort(key=lambda r:r[0])
    (out/f'prints-{dd}.json').write_text(json.dumps(by,separators=(',',':'),allow_nan=False))
    print(dd,len(by),sum(map(len,by.values())),flush=True)

if __name__=='__main__':
    for day in sys.argv[1:]:extract(day)

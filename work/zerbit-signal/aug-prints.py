import requests, concurrent.futures, pathlib
root=pathlib.Path('work/zerbit-signal/aug');root.mkdir(exist_ok=True)
base='https://huggingface.co/datasets/weard22/polymarket-btc-updown-5m-orderbook-tick-data/resolve/main/'
jobs=[(base+'markets.parquet',root/'markets.parquet')]
for d in ['2026-08-15','2026-08-16','2026-08-17','2026-08-18','2026-08-19','2026-08-20','2026-08-21']:
 for folder,name in [('trades','part-0.parquet')]:
  jobs.append((base+folder+'/date='+d+'/'+name,root/(d+'-trades.parquet')))
 name='BTCUSDT-1s-'+d+'.zip'
 jobs.append(('https://data.binance.vision/data/spot/daily/klines/BTCUSDT/1s/'+name,root.parent/'spot'/name))
def get(j):
 u,p=j
 if p.exists():return
 for i in range(3):
  try:
   with requests.get(u,stream=True,timeout=60) as r:
    r.raise_for_status()
    with p.with_suffix('.tmp').open('wb') as f:
     for b in r.iter_content(2**20):f.write(b)
   p.with_suffix('.tmp').replace(p);print(p,flush=True);return
  except Exception as e: print(str(e)[:160],flush=True)
with concurrent.futures.ThreadPoolExecutor(8) as ex:list(ex.map(get,jobs))


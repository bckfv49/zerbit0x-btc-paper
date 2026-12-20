from pathlib import Path
import numpy as np,pyarrow.parquet as pq,pyarrow.compute as pc,pyarrow as pa
import json,struct,zlib,sys
from itertools import groupby
import os
P=Path(os.environ['PULSE_WORK']).resolve()/'pulse-holdout20'
A=P/'fresh'
def groups(source):
 for b in pq.ParquetFile(source).iter_batches(batch_size=250000):
  d=b.column(0).dictionary_encode()
  ids=d.indices.to_numpy()
  ix=np.flatnonzero(ids[1:]!=ids[:-1])+1
  for i,j in zip(np.r_[0,ix],np.r_[ix,len(ids)]):
   yield int(d.dictionary[int(ids[i])].as_py().split('-')[-1]),b.slice(int(i),int(j-i))
def day(dd):
 prefix='2026-08-'+dd
 f=prefix+'-part-0.parquet'
 src=A/f if (A/f).is_file() else P.parent/'pulse-momentum-16'/f
 res={}
 for r in pq.read_table(P.parent/'zerbit-signal'/'aug'/'markets.parquet').to_pylist():
  if r['winning_outcome'] in ('yes','no') and r['resolved_received_at']:
   k=int(r['start_time'].timestamp())
   res[k]=[int(r['winning_outcome']=='no'),int((r['resolved_received_at']-r['resolved_received_at'].replace(year=1970,month=1,day=1,hour=0,minute=0,second=0,microsecond=0)).total_seconds()*1000)]
 trades={}
 for b in pq.ParquetFile(A/(prefix+'-trades.parquet')).iter_batches(batch_size=50000):
  b=b.filter(pc.and_(pc.equal(b.column(7),'SELL'),pc.less(b.column(5),.46)))
  for r in b.to_pylist():
   k=int(r['market_slug'].split('-')[-1])
   trades.setdefault(k,[]).append([int((r['timestamp']-r['timestamp'].replace(year=1970,month=1,day=1,hour=0,minute=0,second=0,microsecond=0)).total_seconds()*1000),r['outcome'],r['price'],r['size']])
 seen=set();count=0
 out=Path(os.environ.get('PULSE_REPLAY_OUTPUT',Path(__file__).resolve().parent/'results'))/('dense-'+dd)
 out.mkdir(exist_ok=True,parents=True)
 for k,events in groupby(groups(src),lambda r:r[0]):
  batches=[b for _,b in events]
  assert k not in seen;seen.add(k)
  if k not in res:continue
  if (out/(str(k)+'.binz')).exists():count+=1;continue
  t=pa.Table.from_batches(batches)
  book=pc.equal(t['event_type'],'book')
  t=t.filter(pc.or_kleene(book,pc.and_(pc.equal(t['event_type'],'price_change'),pc.greater(t['pc_price'],0))))
  snap=pc.equal(t['event_type'],'book')
  b=t.filter(snap).select(['ask_prices','ask_sizes','bid_prices','bid_sizes']).combine_chunks()
  rec=np.zeros(len(t),dtype=[('ts','<i4'),('rx','<i4'),('p','<i2'),('a','<i2'),('b','<i2'),('q','<f8')])
  rec['ts']=t['timestamp'].cast(pa.int64()).to_numpy()//1000-k*1000
  rec['rx']=(t['local_timestamp'].cast(pa.int64()).to_numpy()+999)//1000-k*1000
  rec['rx']=np.maximum(rec['rx'],rec['ts'])
  for code,name in [('p','pc_price'),('a','best_ask'),('b','best_bid')]:
   rec[code]=np.rint(t[name].fill_null(0).to_numpy()*1000)
  rec['p'][pc.equal(t['pc_side'],'BUY').fill_null(False).to_numpy()]*=-1
  rec['q']=t['pc_size'].fill_null(0).to_numpy()
  rec['q'][snap.to_numpy()]=np.arange(len(b))
  assert np.sum(rec['p']==0)==len(b)
  keep=(rec['rx']<301000)
  if np.any((rec['p']==0)&(rec['rx']<=0)):
   pre=np.max(rec['rx'][(rec['p']==0)&(rec['rx']<=0)])
   keep &= (rec['rx']>=pre)
  rec=rec[keep]
  if len(rec)==0:continue
  if np.any(np.diff(rec['rx'])<0):rec=rec[np.argsort(rec['rx'],kind='stable')]
  meta=json.dumps([k,*res[k],trades.get(k,[])],separators=(',',':')).encode()
  buf=[struct.pack('<III',len(meta),len(b),len(rec)),meta,rec.tobytes()]
  for side in ('ask','bid'):
   a=b[side+'_prices'].chunk(0);v=b[side+'_sizes'].chunk(0)
   assert a.offset==0 and a.offsets[-1].as_py()==len(a.values)
   buf.extend([np.asarray(a.offsets,dtype='<u4').tobytes(),np.rint(a.values.to_numpy()*1000).astype('<u2').tobytes(),np.asarray(v.values,dtype='<f8').tobytes()])
  (out/(str(k)+'.binz')).write_bytes(zlib.compress(b''.join(buf),1))
  count+=1
 print(dd,count,flush=True)
for dd in sys.argv[1:]:day(dd)

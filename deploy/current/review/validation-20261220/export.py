from score import *
import csv, sys
PUBLISH=Path(sys.argv[1]) if len(sys.argv)>1 else P/'results'
PUBLISH.mkdir(exist_ok=True,parents=True)
def export(name,records):
 with (PUBLISH/name).open('w',encoding='utf-8-sig',newline='')as f:
  w=csv.writer(f,delimiter=';')
  for row in records:
   w.writerow([str(round(x,6)).replace('.',',')if isinstance(x,float)else x for x in row])
hist=rows(DAYS)
orders=[['Старт рынка UTC (секунды Unix)','Модель сигнала','Фаза','Секунда Binance','Момент сигнала UTC мс','Прибытие UTC мс','Снимок исполнения UTC мс','Ставка комиссии','Сторона','Цена сигнала','Лимит','Доли заявки','Доллары заявки','Исполнено долей','Комиссии','Израсходовано','Победитель','Результат сигнала $','Пропуск исполнения','Базовая модель','Допустил отбор','Отсечено фильтром']]
for r in hist:
 tr=r['control'];f=tr.get('fill',{})
 orders.append([r['start'],r['model'],r['leg'],round(r['sec'],3),r['at'],tr['at'],['Up','Down'][r['side']],r['initial'][0][0],r['order']['maxPrice'],r['order'].get('shares'),r['order'].get('dollars'),f.get('qty',0),f.get('fee',0),f.get('cost',0),['Up','Down'][r['winner']],net(r)[1],tr.get('reason')or(''if f else 'miss'),MODELS[r['original']],', '.join(MODELS[n]for n,v in r['options'].items()if not v.get('skip')),', '.join(MODELS[n]+' / '+v['skip']for n,v in r['options'].items()if v.get('skip'))])
export('signals.csv',orders)
print('Exported',len(orders)-1,'signals')

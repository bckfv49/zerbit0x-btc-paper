// Offline, read-only snapshot of seven services. No keys or live orders.
import {DatabaseSync} from 'node:sqlite'
import {routes,openingAt} from './common.mjs'
const [root,start]=process.argv.slice(2)
if(!root||!start)throw Error('usage: node seed.mjs STATE_ROOT FIRST_WINDOW_SECONDS')
const ledgers={}
for(const service of Object.keys(routes)){
  const db=new DatabaseSync(root+'/zerbit-'+service+'/paper.sqlite',{readOnly:true})
  const meta=JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get().data)
  const rows=db.prepare('SELECT data FROM samples').all().map(row=>JSON.parse(row.data))
  db.close()
  ledgers[service]={meta,rows}
}
console.log(JSON.stringify(openingAt(Number(start),ledgers)))

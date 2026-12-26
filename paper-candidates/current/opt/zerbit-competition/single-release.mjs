import {cross} from './competition.mjs'
export function prepare(row,book,source,min){
  row.min=min
  row.pricing='nex-event-v2'
  row.nex={lane:source.lane??source.source,age:book.age(row.at),
    times:book.books.map(b=>[b.t,b.rx]),...book.cursors[row.side]}
  row.initial=book.levels(row.side,row.at).slice(0,20)
}
export function execute(releases,row,book,done){
  releases.add(book,row.side,row.at,175,false,result=>{
    const {at,observedAt,levels,reason,ahead,age,seq,epoch}=result
    row.depth={175:{at,observedAt,reason,valid:!reason,ahead,age,seq,epoch,offers:levels?.slice(0,20)}}
    const tr=reason?{reason,at}:cross(row,'control',levels,ahead,at)
    row.trade={...tr,ms:at-row.at,observedAt,age,seq,epoch}
    done(row.trade)
  })
}

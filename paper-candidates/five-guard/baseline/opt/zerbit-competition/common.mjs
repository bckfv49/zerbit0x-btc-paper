// A signal belongs to a single market, source tick, model, leg and size.
// The execution scenarios share that decision, never an account balance.
import {lags} from './shadow-rules.mjs'

export const routes = {
  replica:'replica', 'fast-replica':'replicaFast', 'gravia-replica':'replicaGravia',
  'latency-v3':'v3', 'fast-v3':'v3Fast', 'gravia-v3':'v3Gravia', late:'late'
}
export const variants = {
  lateControl:'base', late5:'plain5', late6:'plain6',
  lateGravia5:'gravia5', lateGravia6:'gravia6'
}
export const isV3 = name => name.startsWith('v3')
export const signalId = r => [r.start,r.sec,r.model,r.leg,r.order.dollars].join(':')
export const ledgerId = (model,r) => isV3(model) ? r.start+':'+r.sec : [r.start,r.sec,r.leg].join(':')
export function belongs(model,r){
  return model==='late' ? (r.model==='replica'&&!r.solo)||r.model==='extra' : model===r.model
}

// Wallet deltas include the unspent part of a live limit and all unresolved fills.
export function debit(r,tr){
  if(!tr)return r.reserve
  const f=tr.fill
  let used=f ? f.cost-(r.payouts ? r.payouts[r.side]*f.qty/1e6 : 0) : 0
  if(tr.resting)used+=(50-(f?.qty??0))*.46
  if(!Number.isFinite(used))throw Error('invalid paper debit')
  return used
}
export function riskKeys(model,leg,row){
  if(!isV3(model))return [model]
  // Older signals keep their historical debits and payouts, including outstanding fills.
  const enabled=row?.probes?.[0]?.reason==='retired'?lags.filter(ms=>ms>0):lags
  return [model,...enabled.map(ms=>model+':'+leg+':'+ms)]
}

// Capture the original wallets ONCE, while their writers are stopped.
// Only the payout side of old unresolved positions remains to be credited.
export function openingAt(start,ledgers){
  if(!Number.isSafeInteger(start)||start%300)throw Error('start must be a BTC window')
  const cash={},pending={},started={}
  for(const [service,model] of Object.entries(routes)){
    const {meta,rows}=ledgers[service]
    if(!meta.paper||meta.version!==(isV3(model)?3:4)||meta.common)throw Error('wrong starting ledger '+service)
    started[service]=meta.started
    const models=model==='late'?Object.keys(variants):[model]
    for(const name of models)for(const leg of ['early','late']){
      for(const k of riskKeys(name,leg))cash[k]=4114
    }
    for(const r of rows){
      if(r.start>=start)throw Error('overlapping window '+service)
      if(!r.payouts)pending[r.condition]??={start:r.start,claims:[]}
      for(const name of models){
        const column=isV3(name)?175:model==='late'&&r.leg==='late'?variants[name]:'trade'
        if(model==='late'&&r.leg==='late'&&!r[column])continue
        for(const k of riskKeys(name,r.leg)){
          const tr=r[k===name?column:k.split(':')[2]]
          if(!tr||tr.resting||tr.pending)throw Error('unfinished request '+service)
          cash[k]-=debit(r,tr)
          if(!r.payouts&&tr.fill)pending[r.condition].claims.push([k,r.side,tr.fill.qty])
        }
      }
    }
  }
  if(Object.values(cash).some(v=>!Number.isFinite(v)||v<0))throw Error('invalid opening cash')
  return {start,cash,pending,started,paid:{}}
}

// Per-account cash checks use original starting balances. Only new controls
// affect the ordinary accounts. The five scenarios retain their own history.
export function walletTrade(r,id,tr){
  return r.cashSkips?.includes(id)?{reason:'cash'}:tr
}
export class Reserves {
  constructor(opening,keys){
    this.opening=opening
    this.keys=keys
    this.balance={...opening.cash}
    this.previous=new WeakMap()
  }
  update(r){
    const changes=[]
    for(const name of r.accounts){
      for(const k of this.keys)changes.push([name+'/'+k,debit(r,walletTrade(r,name+'/'+k,r[k]))])
      if(!r.commonId)continue
      for(const k of riskKeys(name,r.leg,r)){
        const ms=k===name?175:Number(k.split(':')[2])
        changes.push([k,debit(r,walletTrade(r,k,ms===175?r.control:r.probes?.[ms]))])
      }
    }
    for(const [k,d] of this.previous.get(r)??[])this.balance[k]+=d
    for(const [k,d] of changes)this.balance[k]=(this.balance[k]??4114)-d
    this.previous.set(r,changes)
  }
  // Mark every wallet at decision time, before any fill is observable.
  // The intent and book evidence are retained even for unfunded accounts.
  authorize(r){
    if(!(Number.isFinite(r.reserve)&&r.reserve>0))throw Error('invalid reservation')
    const misses=[]
    for(const name of r.accounts){
      for(const key of this.keys){
        const id=name+'/'+key
        if(!((this.balance[id]??4114)>=r.reserve))misses.push(id)
      }
      for(const k of riskKeys(name,r.leg,r))if(!(this.balance[k]>=r.reserve))misses.push(k)
    }
    if(misses.length)r.cashSkips=misses
    return misses
  }
  canPlace(r){
    return r.accounts.some(k=>this.balance[k]>=r.reserve)
  }
  resolve(condition,payouts,settledMs){
    const {pending,paid,cash}=this.opening
    if(!pending[condition])return
    for(const [k,side,qty] of pending[condition].claims){
      const amount=payouts[side]*qty/1e6
      cash[k]+=amount
      this.balance[k]+=amount
    }
    paid[condition]={payouts,settledMs}
    delete pending[condition]
  }
}

export function project(model,r,old){
  if(!belongs(model,r)||r.commonId!==signalId(r))throw Error('signal route mismatch')
  if(old&&(!old.commonId||old.condition!==r.condition||old.side!==r.side||
     (r.model!=='extra'&&old.commonId!==r.commonId)))throw Error('refusing ledger collision')
  const {start,sec,side,condition,leg,at,move,spotLag,rate,order,reserve,twap,tradeId,tradeTime,
         commonId,rev,nex,pricing,payouts,settledMs,control,cashSkips,entryRisk}=r
  const base={start,sec,side,condition,leg,at,move,spotLag,rate,twap,tradeId,tradeTime,
              commonId,rev,nex,pricing,payouts,settledMs,...(entryRisk?{entryRisk}:{})}
  if(r.model==='extra'){
    // Both sizes share one historical Late row. Persist each independent leg.
    const d=order.dollars
    if(![5,6].includes(d))throw Error('unexpected Late size')
    const result={...old,...base,commonId:[start,sec,'extra'].join(':'),gap:r.gap,
      ask:r.initial[0][0],trade:{reason:'shadow'},['gate'+d]:r.gate,
      ['signal'+d]:commonId,['plain'+d]:walletTrade(r,'late'+d,control??{pending:true})}
    if(r.gate==='pass')result['gravia'+d]=walletTrade(r,'lateGravia'+d,control??{pending:true})
    return result
  }
  if(isV3(model)){
    return {...base,order,reserve,age:nex.age,ask:r.initial.slice(0,3),bid:r.bid,
      imbalance:r.imbalance,...Object.fromEntries(Object.entries(r.probes??{}).map(([k,v])=>[k,walletTrade(r,model+':'+leg+':'+k,v)])),175:walletTrade(r,model,control)}
  }
  return {...base,order,reserve,ask:r.initial[0][0],cashSkips,trade:model==='late'?control:walletTrade(r,model,control)}
}

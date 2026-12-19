'use strict'

// This is a finance-only overlay. No changes to orders, platform receipts,
// grants or task outcomes. A real timestamp always supersedes a manual one.
module.exports = function createTimeReviews(core) {
  const {belongs,orderNumber,tradeIds,versionOf,attemptKey,isBound,receipts,refId,
    time,reason,query,split,requireRole,day,money}=core
  const kind='timeReview'
  function gaps(ctx,o,p,bound) {
    const safe=bound && !p.conflict && !p.pendingRefund && !o.pendingRefund &&
      !p.needsAck && !o.needsDeliveryAck && !o.reviewReason && !o.awaitingTradeIds?.length &&
      ['refunded','delivered'].includes(o.state) && (p.refunded || p.granted)
    const items=[]
    function add(type,amount,id='') {
      const key=ctx.key(kind,JSON.stringify([ctx.scope,ctx.appid,o._id,p.tradeId,p.platformId,
        type,id,amount,p.paidAt,p.amount]))
      items.push({key,kind:type,amount,id,handled:false,handledAt:0,
        canDate:!!(safe && type==='refund' && p.paidAt && refId(id)),canHandle:!!safe})
    }
    if(!p.paidAt)add('paid',p.amount)
    for(const r of p.parts)if(!r.at)add('refund',r.amount,r.id)
    return items
  }
  // A case is identified by the exact payment, event and amount, never by
  // timestamp, position in a list, customer identity or an order alone.
  function match(ctx,row,key) {
    return row && row._id===key && row.kind===kind && row.appid===ctx.appid && row.scope===ctx.scope &&
      (row.mode==='handled' && row.at===0 || row.mode==='date' && time(row.at) && row.at<=ctx.now)
  }
  async function read(ctx,keys) {
    const map=new Map()
    for(const ids of split([...new Set(keys)],50)){
      const rows=await query(ctx,'ledger',{kind,appid:ctx.appid,scope:ctx.scope,_id:ctx.db.command.in(ids)},ids.length)
      for(const r of rows)if(match(ctx,r,r._id))map.set(r._id,r)
    }
    return map
  }
  function items(ctx,o,p,attempt) {
    return gaps(ctx,o,p,o.protocol!==2 || !!attempt && attempt.platformId===p.platformId)
  }
  async function decorate(ctx,o,ps,map) {
    const pending=new Map(ps.map(p=>[p.tradeId,items(ctx,o,p,map.get(p.tradeId))]))
    const marks=await read(ctx,[...pending.values()].flat().filter(x=>x.canHandle).map(x=>x.key))
    for(const p of ps) {
      const gaps=pending.get(p.tradeId).filter(g=>{
        const mark=marks.get(g.key)
        if(mark?.mode==='date' && g.canDate && mark.at>=p.paidAt) {
          const part=p.parts.find(r=>r.id===g.id && r.amount===g.amount && !r.at)
          if(part){part.at=mark.at;part.manual=true;return false}
        }
        if(mark?.mode==='handled')Object.assign(g,{handled:true,handledAt:mark.updatedAt,canHandle:false})
        if(ctx.role!=='owner')Object.assign(g,{canDate:false,canHandle:false})
        return true
      })
      pending.set(p.tradeId,gaps)
    }
    return pending
  }
  async function resolve(ctx,p) {
    requireRole(ctx)
    const {orderId,tradeId,key,mode,at}=p
    const fields=['orderId','tradeId','key','mode','at','version','reason','confirmed']
    if(Object.keys(p).some(k=>!fields.includes(k)) || p.confirmed!==true || !orderNumber(orderId) ||
        !refId(tradeId) || typeof key!=='string' || !/^[a-f0-9]{32}$/.test(key) ||
        !['handled','date'].includes(mode) || (mode==='handled'?at!==0:!time(at)||at>ctx.now)){
      ctx.fail('INVALID_REVIEW','请核对凭证和处理方式')
    }
    const memo=reason(ctx,p)
    return ctx.atomic(async tx=>{
      const stale=()=>ctx.fail('STALE_REVIEW','交易或处理记录已变化，请刷新后核对')
      const o=await ctx.read('orders',orderId,tx)
      if(!belongs(ctx,o)||o._id!==orderId||versionOf(ctx,o)!==p.version||!tradeIds(o).includes(tradeId))return stale()
      const a=o.protocol===2?await ctx.read('transactions',attemptKey(ctx,tradeId),tx):null
      if(o.protocol===2&&!isBound(ctx,o,a))return stale()
      const charge=receipts(o,new Map(a?[[tradeId,a]]:[])).find(x=>x.tradeId===tradeId)
      const g=charge && items(ctx,o,charge,a).find(x=>x.key===key)
      if(!g?.canHandle)return stale()
      if(mode==='date' && (!g.canDate || at<charge.paidAt || at<(time(o.createdAt)||0)))
        ctx.fail('INVALID_DATE','请核对退款成功时间，不能早于付款或晚于现在')
      const prior=await ctx.read('ledger',key,tx)
      if(prior && (!match(ctx,prior,key)||prior.mode!=='handled'||mode!=='date'))return stale()
      const label=g.kind==='paid'?'收款':'退款'
      const result=mode==='date'?'补录退款时间 '+day(at)+' '+new Date(at+28800000).toISOString().slice(11,19):
        label+'时间已人工核实，未计入期间收支'
      ctx.audit({targetId:orderId,reason:memo,summary:result+' · '+money(g.amount)+' · 凭据摘要 '+key.slice(-8)})
      await ctx.ref('ledger',key,tx).set({data:{kind,scope:ctx.scope,appid:ctx.appid,orderId,tradeId,
        mode,at,amount:g.amount,event:g.kind,actorId:ctx.actorId,requestId:ctx.requestId,
        createdAt:prior?.createdAt||ctx.now,updatedAt:ctx.now}})
      return {mode,at}
    })
  }
  return {gaps,items,read,decorate,resolve}
}

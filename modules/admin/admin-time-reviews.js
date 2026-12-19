'use strict'

// Financial reviews live in the private ledger. A missing booking date never
// cancels a known receipt. The original payment, grants and tasks are read-only.
module.exports = function createTimeReviews(core) {
  const {belongs,orderNumber,tradeIds,versionOf,attemptKey,isBound,receipts,refId,
    time,reason,query,split,requireRole,day,money,fee}=core
  const kind='timeReview'
  const outcomes={paid:'已收款',unpaid:'未收款',refunded:'已退款'}
  function gaps(ctx,o,p,bound) {
    const safe=bound && !p.conflict && !p.pendingRefund && !o.pendingRefund &&
      !p.needsAck && !o.needsDeliveryAck && !o.reviewReason && !o.awaitingTradeIds?.length &&
      ['refunded','delivered'].includes(o.state) && (p.refunded || p.granted)
    const items=[]
    function add(type,amount,id='') {
      // Keep the original key so old handled/date annotations stay effective.
      const key=ctx.key(kind,JSON.stringify([ctx.scope,ctx.appid,o._id,p.tradeId,p.platformId,
        type,id,amount,p.paidAt,p.amount]))
      const outcome=type==='refund'?'refunded':'paid'
      items.push({key,kind:type,amount,id,handled:false,handledAt:0,
        chargeAmount:p.amount,refundAmount:type==='refund'?amount:0,earliestAt:p.paidAt,
        outcome,allowed:safe?[outcome]:[],
        canDate:!!(safe && type==='refund' && p.paidAt && refId(id)),canHandle:!!safe})
    }
    if(!p.paidAt)add('paid',p.amount)
    for(const r of p.parts)if(!r.at)add('refund',r.amount,r.id)
    return items
  }
  // Only a legacy unresolved, single-attempt record can have an open choice.
  // Never create one from an ordinary checkout, cancelled order or dispute.
  function unresolved(ctx,o) {
    if(!belongs(ctx,o)||o.protocol===2||o.state!=='pending'||!fee(o.price)||!time(o.createdAt)||
      !['PAYMENT_RECORD_MISSING','RECONCILIATION_REQUIRED'].includes(o.reviewReason)||
      o.platformId||o.transactionId||o.paidTradeId||o.paidAt||o.paymentVerifiedAt||o.paidCount||
      o.cancelVerifiedAt||o.closedAt||o.needsDeliveryAck||o.pendingRefund||o.refundAmount||o.refundId||
      o.refundStatus||o.refundedAt||o.refunds?.length||o.refundDates?.length||o.partialRefund||
      (o.refundLeftFee!=null && o.refundLeftFee!==o.price)||
      o.awaitingTradeIds?.length||o.payments?.length||tradeIds(o).length!==1||tradeIds(o)[0]!==o._id)return null
    const key=ctx.key(kind,JSON.stringify([ctx.scope,ctx.appid,o._id,'result',o.createdAt,o.price]))
    return {key,kind:'result',id:'',amount:o.price,chargeAmount:o.price,refundAmount:0,
      outcome:'',allowed:Object.keys(outcomes),handled:false,handledAt:0,canHandle:true,canDate:true,earliestAt:o.createdAt}
  }
  function match(ctx,row,key) {
    return row && row._id===key && row.kind===kind && row.appid===ctx.appid && row.scope===ctx.scope &&
      (row.mode==='handled' && row.at===0 || row.mode==='date' && time(row.at) && row.at<=ctx.now)
  }
  async function read(ctx,keys) {
    const map=new Map()
    for(const ids of split([...new Set(keys)],50)){
      const rows=await query(ctx,'ledger',{kind,appid:ctx.appid,scope:ctx.scope,_id:ctx.db.command.in(ids)},ids.length)
      for(const r of rows)if(match(ctx,r,r._id)){
        // The ledger's server clock is a booking time, not a payment receipt.
        // Only old records without a creation time can use their update time.
        const first=time(r.createdAt??r.updatedAt)
        const bookingAt=first<=ctx.now?first:0
        map.set(r._id,{...r,bookingAt})
      }
    }
    return map
  }
  function items(ctx,o,p,attempt) {
    return gaps(ctx,o,p,o.protocol!==2 || !!attempt && attempt.platformId===p.platformId)
  }
  async function decorate(ctx,o,ps,map) {
    const pending=new Map(ps.map(p=>[p.tradeId,items(ctx,o,p,map.get(p.tradeId))]))
    const open=unresolved(ctx,o)
    if(open)pending.set(o._id,[open])
    const marks=await read(ctx,[...pending.values()].flat().filter(x=>x.canHandle).map(x=>x.key))
    for(const [tradeId,list] of pending){
      const p=ps.find(p=>p.tradeId===tradeId)
      pending.set(tradeId,list.filter(g=>{
        const mark=marks.get(g.key)
        if(p && mark?.mode==='date' && g.canDate && mark.at>=p.paidAt) {
          const part=p.parts.find(r=>r.id===g.id && r.amount===g.amount && !r.at)
          if(part){part.at=mark.at;part.manual=true;return false}
        }
        if(mark) {
          Object.assign(g,{handled:true,handledAt:mark.updatedAt,canHandle:false})
          if(mark.bookingAt&&mark.outcome!=='unpaid'){
            g.bookingAt=mark.bookingAt
            if(p&&g.kind==='refund'&&mark.mode==='handled'){
              const part=p.parts.find(r=>r.id===g.id&&r.amount===g.amount&&!r.at)
              if(part)Object.assign(part,{manual:true,bookingAt:mark.bookingAt})
            }
          }
          if(g.kind==='result')Object.assign(g,{outcome:mark.outcome,allowed:[mark.outcome],
            refundAmount:mark.refundAmount,canDate:mark.outcome==='refunded'&&!mark.at,at:mark.at})
        }
        if(ctx.role!=='owner')Object.assign(g,{canDate:false,canHandle:false,allowed:[]})
        return true
      }))
    }
    return pending
  }
  async function resolve(ctx,p) {
    requireRole(ctx)
    const {orderId,tradeId,key,mode,at}=p
    const fields=['orderId','tradeId','key','mode','at','version','reason','confirmed']
    if(mode==='outcome')fields.push('outcome','refundAmount')
    if(Object.keys(p).some(k=>!fields.includes(k)) || p.confirmed!==true || !orderNumber(orderId) ||
        !refId(tradeId) || typeof key!=='string' || !/^[a-f0-9]{32}$/.test(key) ||
        !['handled','date','outcome'].includes(mode) || (mode==='handled'&&at!==0) ||
        (mode==='date'&&!at) || (at!==0 && (!time(at)||at>ctx.now))){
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
      const g=charge?items(ctx,o,charge,a).find(x=>x.key===key):unresolved(ctx,o)
      if(!g?.canHandle||g.key!==key)return stale()
      const prior=await ctx.read('ledger',key,tx)
      if(prior && (!match(ctx,prior,key)||prior.mode!=='handled'||mode!=='date'))return stale()
      const outcome=mode==='outcome'?p.outcome:prior?.outcome||g.outcome
      const refundAmount=mode==='outcome'?p.refundAmount:prior?.refundAmount??g.refundAmount
      if(!g.allowed.includes(outcome) || (g.kind!=='result' && refundAmount!==g.refundAmount) ||
        (outcome==='refunded' ? !fee(refundAmount)||refundAmount>g.chargeAmount : refundAmount!==0))
        ctx.fail('INVALID_OUTCOME','核对结果或金额与凭证不符')
      if(at && (outcome!=='refunded'||!g.canDate||at<g.earliestAt||at<(time(o.createdAt)||0)))
        ctx.fail('INVALID_DATE','请核对退款成功时间，不能早于收款或晚于现在')
      const when=at?' · '+day(at)+' '+new Date(at+28800000).toISOString().slice(11,19):''
      const amount=outcome==='unpaid'?0:refundAmount||g.chargeAmount
      ctx.audit({targetId:orderId,reason:memo,summary:outcomes[outcome]+' '+money(amount)+when+' · 凭据摘要 '+key.slice(-8)})
      const stored=at?'date':'handled'
      await ctx.ref('ledger',key,tx).set({data:{kind,scope:ctx.scope,appid:ctx.appid,orderId,tradeId,
        mode:stored,outcome,refundAmount,at,amount:g.amount,event:g.kind,actorId:ctx.actorId,requestId:ctx.requestId,
        createdAt:prior?.createdAt||ctx.now,updatedAt:ctx.now}})
      return {mode,at,outcome,refundAmount}
    })
  }
  return {gaps,items,read,decorate,resolve,unresolved}
}

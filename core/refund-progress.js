'use strict'

// Read model only. No customer-provided IDs, writes or calls to the payment worker.
// Both lists resolve the same command pointer for each eligible paid trade.
const {pointerId}=require('./refund-command')
const {maxTrades}=require('./order-ids')

function booked(command,charge) {
  return !!command?.refundWxId && [charge?.parts,charge?.refundDates,charge?.refunds].some(
    rows=>Array.isArray(rows)&&rows.some(r=>r.id===command.refundWxId&&r.amount===command.amount))
}

function candidates(ctx,orders) {
  const refs=new Map()
  for(const o of orders) {
    if(ctx.scope!=='live'||o.env!==0||o.appid!==ctx.appid||o.protocol!==2||o.state!=='delivered')continue
    for(const p of (o.payments||[]).slice(0,maxTrades)){
      if(!p.platformId||!o.tradeIds?.includes(p.tradeId)||p.refunded||p.refundAmount>=o.price||
        (p.orderType!=null&&p.orderType!==0))continue
      refs.set(pointerId(ctx.key,o._id,p.tradeId),{order:o,charge:p})
    }
  }
  return refs
}

function match(ctx,refs,records) {
  const result=new Map()
  for(const r of records) {
    const ref=refs.get(r._id)
    if(!ref||r.kind!=='refundCommand'||r.appid!==ctx.appid||r.scope!==ctx.scope||
      r.orderId!==ref.order._id||r.tradeId!==ref.charge.tradeId||r.active!==true||
      !['queued','processing','uncertain'].includes(r.state)||booked(r,ref.charge))continue
    result.set(r.orderId,r.tradeId)
  }
  return result
}

async function progress(ctx,orders,collection) {
  const refs=candidates(ctx,orders)
  const ids=[...refs.keys()], records=[]
  for(let i=0;i<ids.length;i+=50){
    const batch=ids.slice(i,i+50)
    const rows=await collection().where({_id:ctx.db.command.in(batch),active:true,kind:'refundCommand',
      scope:ctx.scope,appid:ctx.appid}).field({_id:true,appid:true,scope:true,kind:true,active:true,
      state:true,orderId:true,tradeId:true,refundWxId:true,amount:true}).limit(batch.length).get()
    records.push(...rows.data)
  }
  return match(ctx,refs,records)
}

module.exports={progress,booked,candidates,match}

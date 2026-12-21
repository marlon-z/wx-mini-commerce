'use strict'
const {pointerId,refundNumber,canOperate,matches}=require('../../core/refund-command')

// An accepted command can be queried many times, but the transition to
// dispatchedAt is irreversible. A timeout, lost lease or crash after that
// point can only lead to query_order with the original refund identifier.
module.exports=function createRefundTasks({store,target,payment,enabled}) {
  const {db,doc,read,key}=store
  const allowed=t=>canOperate(target,t.actorId) && enabled() && t.scope===target.scope &&
    t.appid===target.appid && t.refundOrderId===refundNumber(key,t)
  const pointer=(tx,t)=>doc(tx,'ledger',pointerId(key,t.orderId,t.tradeId))
  const bound=(t,r)=>r?.kind==='refundCommand' && r.active && r.requestId===t.requestId &&
    r.appid===t.appid && r.scope===t.scope && r.actorId===t.actorId && r.amount===t.amount &&
    r.orderId===t.orderId && r.tradeId===t.tradeId

  async function acquire(id,lease) {
    return db.runTransaction(async tx=>{
      const ref=doc(tx,'tasks',id),t=await read(ref),now=Date.now()
      if(!t || t.kind!=='refund' || t.requestId!==id || !['queued','awaiting'].includes(t.status) ||
          t.leaseUntil>now || !allowed(t) || !bound(t,await read(pointer(tx,t)))) return null
      const row=await read(doc(tx,'orders',t.orderId))
      if(!row || row.appid!==t.appid || row.env!==0 || !row.openid) return null
      await ref.update({data:{lease,leaseUntil:now+90000,attempts:(t.attempts||0)+1}})
      return {...t,openid:row.openid,lease}
    })
  }

  async function markDispatched(task,deadline) {
    return db.runTransaction(async tx=>{
      const ref=doc(tx,'tasks',task.requestId),t=await read(ref)
      if(!t || t.lease!==task.lease || t.status!=='queued' || t.dispatchedAt || !allowed(t) ||
          !bound(t,await read(pointer(tx,t)))) return false
      const order=await read(doc(tx,'orders',t.orderId))
      const attempt=order?.protocol===2?await read(doc(tx,'transactions',key('attempt',t.appid,0,t.tradeId))):null
      const now=Date.now()
      if(now>=t.expiresAt || now>=t.leaseUntil || now>=deadline || order?.openid!==task.openid ||
          !matches(t,order,attempt,now)) return false
      await ref.update({data:{dispatchedAt:now,outcome:'uncertain'}})
      await pointer(tx,t).update({data:{state:'processing',updatedAt:now}})
      return true
    })
  }

  async function save(task,{outcome,refundWxId}) {
    const id=task.requestId
    await db.runTransaction(async tx=>{
      const ref=doc(tx,'tasks',id),t=await read(ref)
      if(!t || t.lease!==task.lease || !bound(t,await read(pointer(tx,t)))) return
      const at=Date.now(),complete=['refunded','partial'].includes(outcome)
      const active=!complete && outcome!=='failed'
      // Bounded background work. The owner can always recheck a paused task;
      // a missing result never makes its remaining balance spendable again.
      const status=complete?'completed':!active?'failed':t.attempts>=10?'awaiting':'queued'
      const state=complete?'completed':outcome
      const nextCheckAt=active?at+Math.min(3600000,30000*2**Math.min(t.attempts,7)):0
      await ref.update({data:{status,outcome,leaseUntil:0,updatedAt:at,nextCheckAt,...(refundWxId?{refundWxId}:{})}})
      await pointer(tx,t).update({data:{state,active,updatedAt:at,...(refundWxId?{refundWxId}:{})}})
      await doc(tx,'audit',key('refund-result',id,t.attempts)).set({data:{appid:t.appid,scope:t.scope,
        role:'owner',actorId:t.actorId,action:'orders.refundResult',targetId:t.orderId,requestId:id,
        status:active?'started':status,createdAt:at,updatedAt:at,
        summary:(complete?'已确认退款':!active?'退款未成功':outcome==='processing'?'微信已受理':'退款结果待确认')+' '+t.amount+' 分'}})
    })
  }

  return async function consumeRefund(id,deadline) {
    if(Date.now()>=deadline)return
    const task=await acquire(id,key('refund',id,Date.now(),Math.random()))
    if(!task)return
    let result
    if(task.dispatchedAt) {
      try { result=await payment.refunds.inspect(task) }
      catch { result={outcome:task.refundWxId?'processing':'uncertain'} }
    } else {
      let submit
      try {
        if(task.expiresAt>Date.now())submit=await payment.refunds.prepare(task)
      } catch { /* A failed preflight has made no money movement. */ }
      if(!submit || !await markDispatched(task,deadline))return save(task,{outcome:'failed'})
      try { result={outcome:'processing',refundWxId:await submit()} }
      catch(error) { result={outcome:error.code==='REFUND_REJECTED'?'failed':'uncertain'} }
    }
    await save(task,result)
  }
}

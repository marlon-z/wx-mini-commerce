'use strict'
module.exports=function createReviewTasks({store,target,payment,enabled}) {
  const {db,names,doc,read,key}=store
  const consumeRefund=require('./refund-tasks')({store,target,payment,enabled})
  const view=t=>t.kind==='refund'?{status:t.status==='awaiting'?'queued':t.status,outcome:t.outcome||'queued',retryAt:t.leaseUntil||0}:
    {status:t.status,retryAt:t.leaseUntil||0}
  // The only client input is an existing, audited task. The transaction below
  // verifies ownership again and obtains the trade and buyer from storage.
  async function checkPaymentTask(actorId,id) {
    if(target.dev||!target.ownerId||actorId!==target.ownerId||
      !enabled())return {error:'DENIED'}
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{12,64}$/.test(id))return {error:'INVALID_TASK'}
    const task=await read(doc(db,'tasks',id))
    if(!task||task.actorId!==actorId||task.requestId!==id||task.appid!==target.appid||
      task.scope!==target.scope||!['check','refund'].includes(task.kind))return {error:'INVALID_TASK'}
    if(task.status!=='queued' && !(task.kind==='refund' && task.status==='awaiting'))
      return task.kind==='refund'?view(task):{status:task.status}
    if(task.leaseUntil>Date.now())return {status:'queued',retryAt:task.leaseUntil}
    await consume(id,Date.now()+20000,task.kind)
    const saved=await read(doc(db,'tasks',id))
    return saved?view(saved):{error:'INVALID_TASK'}
  }
  // One runner per deployment. Dev drains a bounded batch only upon explicit checks.
  async function consume(id,deadline=Infinity,kind) {
    if(kind==='refund')return consumeRefund(id,deadline)
    const now=Date.now(), lease=key(id,now,Math.random())
    const task=await db.runTransaction(async tx=>{
      const ref=doc(tx,'tasks',id),t=await read(ref)
      if(!t||t.status!=='queued'||t.kind!=='check'||t.leaseUntil>now)return null
      const allowed=t.requestId===id&&t.scope===target.scope&&t.appid===target.appid&&
        t.actorId===target.ownerId&&!!t.actorId&&enabled()&&t.expiresAt>now
      const row=allowed && await read(doc(tx,'orders',t.orderId))
      if(!row||row.appid!==t.appid||row.env!==0||
        !(row.protocol===2?row.tradeIds?.includes(t.tradeId):t.tradeId===t.orderId)){
        await ref.update({data:{status:'cancelled',updatedAt:now}})
        return
      }
      await ref.update({data:{lease,leaseUntil:now+90000,attempts:(t.attempts||0)+1}})
      return {...t,openid:row.openid}
    })
    if(!task||Date.now()>=deadline)return
    let result
    try { result=await payment.syncOrder(task.openid,task.orderId,{tradeId:task.tradeId,checkUnpaid:true,deadline}) }catch(_){}
    await db.runTransaction(async tx=>{
      const ref=doc(tx,'tasks',id), t=await read(ref)
      if(!t||t.lease!==lease||t.status!=='queued')return
      const verified=result && !result.deferred && !result.reviewReason && result.verified!==false &&
        ['pending','closed','delivered','refunded'].includes(result.state)
      const status=verified?'completed':t.attempts>=3?'failed':'queued'
      const at=Date.now()
      await ref.update({data:{status,updatedAt:at,leaseUntil:status==='queued'?at+300000:0,
        outcome:['pending','closed','delivered','refunded'].includes(result?.state)?result.state:'unconfirmed'}})
      await doc(tx,'audit',key('task',id,t.attempts)).set({data:{appid:target.appid,scope:target.scope,role:'owner',
        actorId:t.actorId,action:'orders.checkResult',targetId:t.orderId,requestId:id,status:status==='queued'?'started':status,
        createdAt:at,updatedAt:at,summary:verified?'核验结果已记录':status==='queued'?'暂未核实，稍后可继续核对':'查单未完成'}})
    })
  }
  async function run(deadline=Infinity,alreadyChecked=new Set()) {
    const now=Date.now(),cmd=db.command
    // Filter before limit: delayed retries must not hide new confirmations.
    const due=field=>cmd.or([{[field]:cmd.exists(false)},{[field]:cmd.lte(now)}])
    const filter=cmd.and([{status:'queued'},due('nextCheckAt'),due('leaseUntil')])
    const {data}=await db.collection(names.tasks).where(filter).orderBy('createdAt','asc').limit(4).get()
    const row=data.find(x=>x.kind==='refund' || !alreadyChecked.has(x.orderId))
    if(row)await consume(row._id,deadline,row.kind)
  }
  return {run,consume,checkPaymentTask}
}

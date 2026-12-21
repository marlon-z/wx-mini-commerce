'use strict'
const {pointerId,refundNumber,validReason,canOperate,refundable}=require('../../core/refund-command')
const {booked:hasReceipt}=require('../../core/refund-progress')

function refundView(ctx,order,a,t,record,maxRefund,charge) {
  const owner=canOperate(ctx,ctx.actorId) && ctx.role==='owner'
  const open=record?.active===true
  const state=record?.state||''
  const booked=hasReceipt(record,charge)
  const hint=open && booked?'已退款，查询可同步申请进度':{queued:'已确认，等待提交微信',processing:'微信退款处理中',uncertain:'退款结果待确认，请查询原申请，勿重复退款',
    failed:'退款未提交或未成功，请核对微信订单后重试',completed:'微信已确认退款'}[state]||''
  return {canSubmitRefund:!!(owner && !open && maxRefund && refundable(order,a,t,ctx.now)),
    refundState:state,refundHint:hint,refundTaskAmount:record?.amount||0,
    ...(booked?{refundBooked:true}:{}),
    ...(owner && open && record.actorId===ctx.actorId ? {refundTaskId:record.requestId}:{})}
}

// The only owner input sent to the provider is the amount and a reason code.
// Never let a historical registration or its release act as a refund command.
async function enqueue(ctx,tx,order,a,p,memo) {
  if(!canOperate(ctx,ctx.actorId))ctx.fail('DENIED','仅正式环境负责人可发起退款')
  const proof=refundable(order,a,p.tradeId,ctx.now)
  if(!proof)ctx.fail('NOT_REFUNDABLE','请先核对支付渠道、付款凭据及可退期限')
  const refundReason=p.refundReason===undefined?'3':p.refundReason
  if(!validReason(refundReason))ctx.fail('REFUND_REASON','请选择退款原因')
  const {requestId,appid,scope,actorId,now:createdAt}=ctx
  if(await ctx.read('tasks',requestId,tx))ctx.fail('CONFLICT','操作编号已使用')
  const common={appid,scope,actorId,orderId:order._id,tradeId:p.tradeId,amount:p.amount,requestId,createdAt}
  const task={...common,...proof,kind:'refund',refundReason,reason:memo,status:'queued',
    expiresAt:createdAt+300000,refundOrderId:refundNumber(ctx.key,common)}
  const pointer={...common,kind:'refundCommand',active:true,state:'queued'}
  ctx.audit({summary:'确认微信退款 '+p.amount+' 分，商户单号尾号 '+p.tradeId.slice(-4)})
  await ctx.ref('tasks',requestId,tx).set({data:task})
  await ctx.ref('ledger',pointerId(ctx.key,order._id,p.tradeId),tx).set({data:pointer})
  return {queued:true,id:requestId}
}
module.exports={refundView,enqueue,pointerId}

'use strict'
const {bill,format:{money}}=require('../commerce-sdk/index')

// The WeChat reason code is separate from the optional private audit note.
const reasons=['暂无描述','产品问题','售后问题','主动退款','价格问题','其他原因']
const pending=trade=>!trade.payment?.refunded&&['queued','processing','uncertain'].includes(trade.refundState)
const canSubmit=trade=>trade?.canSubmitRefund===true&&trade.payment?.channel==='wx'&&
  !trade.payment.refunded&&!trade.payment.conflict&&!trade.payment.pendingRefund&&
  !trade.reserved&&!trade.requested&&!pending(trade)&&
  Number.isSafeInteger(trade.maxRefund)&&trade.maxRefund>0
const canQuery=trade=>!!trade?.refundTaskId&&trade.payment?.channel==='wx'&&pending(trade)
const states={queued:'退款已提交',processing:'退款处理中',uncertain:'退款结果待确认',failed:'退款失败',completed:'退款已完成'}

function present(trade) {
  const status=trade.payment?.refunded?'':trade.refundHint||states[trade.refundState]||''
  const amount=trade.refundTaskAmount>0?money(trade.refundTaskAmount):''
  return {canSubmitRefund:canSubmit(trade),canQueryRefund:canQuery(trade),
    refundStatus:status&&[amount,status].filter(Boolean).join(' · ')}
}

// Older list responses show only booked amounts. Remember the opaque snapshot
// of a recently viewed pending order, never its ID, amount or task credentials.
// A new snapshot (e.g. a refund posting) automatically stops matching.
const snapshots=new Map()
function remember(row) {
  const key=row.version
  const open=row.trades.some(t=>!t.payment?.refunded&&(pending(t)||t.payment?.pendingRefund))
  if(typeof key==='string'&&key){
    snapshots.delete(key)
    if(open&&row.status==='success')snapshots.set(key,Date.now()+600000)
    if(snapshots.size>32)snapshots.delete(snapshots.keys().next().value)
  }
  return open
}

// An accepted request or a successful refresh is not a receipt.
function display(row) {
  const open=row.trades?remember(row):row.status==='success'&&snapshots.get(row.version)>Date.now()
  const refunding=row.status!=='refunded'&&(row.status==='refunding'||open)
  if(refunding)return {...row,refunding,statusText:'退款中'}
  if(row.status==='success'&&row.partial)return {...row,refunding,statusText:'部分退款',
    flags:row.flags?.split(' · ').filter(x=>x!=='部分退款').join(' · ')||''}
  return {...row,refunding}
}

function form(order,trade) {
  return {tradeId:trade.tradeId,orderId:order.id,version:order.version,cap:money(trade.maxRefund),
    maxRefund:trade.maxRefund,amount:(trade.maxRefund/100).toFixed(2),refundAmountText:money(trade.maxRefund),
    refundReason:'3',reasons}
}

function amountOf(value,cap) {
  if(!/^\d+(?:\.\d{1,2})?$/.test(value))throw Error('请输入退款金额，最多两位小数')
  const amount=bill.cents(value)
  if(!(amount>0&&amount<=cap))throw Error('退款金额应在 ¥0.01 至 '+money(cap)+' 之间')
  return amount
}

function amountText(value,cap) {
  try{return money(amountOf(value,cap))}
  catch(_){return ''}
}

function prepare(order,v,reason) {
  const trade=order?.trades.find(item=>item.tradeId===v.tradeId)
  if(!canSubmit(trade)||order.id!==v.orderId||order.version!==v.version||v.maxRefund!==trade.maxRefund)
    throw Error('退款信息已变化，请刷新订单')
  const amount=amountOf(v.amount,trade.maxRefund)
  if(typeof v.refundReason!=='string'||!/^[0-5]$/.test(v.refundReason))throw Error('请选择退款原因')
  return {
    payload:{orderId:order.id,tradeId:trade.tradeId,version:order.version,amount,refundReason:v.refundReason,reason},
    prompt:'微信普通支付 · 原路退回 '+money(amount)+'\n订单号 '+order.id+'\n商户单号 '+trade.tradeId+
      '\n退款原因 '+reasons[v.refundReason]+'\n提交后无法撤回。'
  }
}

// A completed task can mean that the channel merely accepted our request.
function resultMessage(result) {
  if(result?.error==='DENIED')return '请核对管理权限'
  if(result?.status==='cancelled')return '退款任务已取消'
  if(result?.outcome==='uncertain')return '退款结果待确认，请稍后再查'
  if(result?.status==='failed'||result?.outcome==='failed')return '退款失败，请查看订单'
  if(result?.status==='completed'){
    if(result.outcome==='refunded')return '已全额退款'
    if(result.outcome==='partial')return '已部分退款'
  }
  if(result?.status==='queued'||result?.outcome==='processing')return '退款处理中，请稍后再查'
  return '退款结果待确认，请刷新订单'
}
module.exports={display,remember,canSubmit,canQuery,pending,present,form,amountText,prepare,resultMessage}

'use strict'
// Shared by the trusted admin writer and the payment worker. The lock follows
// one paid attempt, never an entire customer or a multi-payment business order.
const { paymentHistory } = require('./payment-history')
const pointerId = (key,id,t) => key('refund-command',id,t)
const refundNumber = (key,t) => key('xpay-refund',t.scope,t.appid,t.orderId,t.tradeId,t.requestId)
const validReason = v => typeof v === 'string' && /^[0-5]$/.test(v)
const canOperate = (target,actor) => target.scope==='live' && target.dev===false &&
  !!target.ownerId && target.ownerId===actor

function refundable(order,attempt,tradeId,now) {
  if (!order || order.protocol!==2 || !order.tradeIds?.includes(tradeId) || order.env!==0 || !order.openid || !order.productId ||
      !Number.isSafeInteger(order.price) || order.price<=0) return null
  const payments=paymentHistory(order).charges
  const p=payments.find(item=>item.tradeId===tradeId)
  if (!p || !p.platformId || p.refunded || p.pendingRefund ||
      payments.some(other=>other!==p && (other.tradeId===tradeId || other.platformId===p.platformId))) return null
  const a=attempt
  if (!a || a.kind!=='attempt' || a.appid!==order.appid || a.env!==0 ||
      a.orderId!==order._id || a.tradeId!==tradeId || a.openid!==order.openid ||
      a.productId!==order.productId || a.price!==order.price || a.platformId!==p.platformId ||
      (a.orderType??p.orderType)!==0 || (p.orderType!=null && p.orderType!==0) ||
      (a.paidFee!=null && a.paidFee!==order.price) || a.pendingRefund || a.refundSettled) return null
  const paidAt=p.paidAt||a.paidAt, before=p.refundAmount??0
  if (!Number.isSafeInteger(paidAt) || paidAt<=0 || paidAt>now+60000 || now-paidAt>=365*86400000 ||
      !Number.isSafeInteger(before) || before<0 || before>=order.price ||
      (a.refundAmount!=null && a.refundAmount!==before)) return null
  return {before,price:order.price,platformId:p.platformId,paidAt,productId:order.productId}
}

function matches(t,order,attempt,now) {
  const p=refundable(order,attempt,t.tradeId,now)
  return !!p && order.appid===t.appid && order._id===t.orderId &&
    ['before','price','platformId','paidAt','productId'].every(k=>p[k]===t[k]) &&
    Number.isSafeInteger(t.amount) && t.amount>0 && t.amount<=p.price-p.before && validReason(t.refundReason)
}
module.exports={pointerId,refundNumber,validReason,canOperate,refundable,matches}

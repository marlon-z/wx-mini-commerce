'use strict'
const { matches } = require('../../core/refund-command')
const { verifySettlement } = require('./verify-transaction')

// Access to the channel remains in the payment module. An admin request never
// supplies an OpenID, provider reference, environment, balance or credential.
function createRefundCommands({configuration,channel,receiptOrder,confirmRefund}) {
  async function load(t) {
    const config=configuration()
    if (!config || config.appId!==t.appid || config.env!==0) throw Error('REFUND_CONFIG')
    const {order,attempt}=await receiptOrder(t.openid,t.tradeId)
    if (!order || order._id!==t.orderId || order.appid!==t.appid || order.env!==0 ||
        order.openid!==t.openid || order.price!==t.price || order.productId!==t.productId ||
        (attempt||order).platformId!==t.platformId) throw Error('REFUND_TARGET')
    return {config,order,attempt}
  }

  async function prepare(t) {
    const {config,order,attempt}=await load(t)
    if (!matches(t,order,attempt,Date.now()) || typeof channel.refundOrder!=='function') throw Error('REFUND_ORDER')
    const p=await channel.queryOrder(config,order,{order_id:t.tradeId})
    const {paidAt}=verifySettlement(order,t.tradeId,attempt||order,p,{platformId:t.platformId},Date.now())
    // An externally started refund can appear before left_fee changes.
    const prior=(attempt||order).refunds||[]
    const ids=p.refund_info?.refund_order
    if (ids!=null && (!Array.isArray(ids) || ids.some(id=>!t.before || !prior.some(r=>r.id===id && r.amount>0))))
      throw Error('REFUND_PENDING')
    if (p.order_type!==0 || ![2,3,4,5].includes(p.status) || (p.status===5 && !t.before) ||
        p.paid_fee!==t.price || p.left_fee!==t.price-t.before || paidAt!==t.paidAt ||
        (p.openid!=null && p.openid!==order.openid) || (p.product_id!=null && p.product_id!==order.productId))
      throw Error('REFUND_BALANCE')
    // No network write until the caller has durably recorded dispatch.
    return async function submit() {
      const result=await channel.refundOrder(config,{openid:order.openid,order_id:t.tradeId,
        pay_wx_order_id:t.platformId,order_type:0,refund_order_id:t.refundOrderId,
        left_fee:p.left_fee,refund_fee:t.amount,refund_reason:t.refundReason})
      if (result?.errcode!==0 || result.pay_order_id!==t.tradeId || result.pay_wx_order_id!==t.platformId ||
          result.refund_order_id!==t.refundOrderId || !result.refund_wx_order_id) throw Error('REFUND_UNCERTAIN')
      return result.refund_wx_order_id
    }
  }

  async function inspect(t) {
    const {config,order,attempt}=await load(t)
    const r=await channel.queryOrder(config,order,t.refundWxId?{wx_order_id:t.refundWxId}:{order_id:t.refundOrderId})
    if (!r || r.order_type!==1 || r.env_type!==1 || !r.wx_order_id || r.order_id!==t.refundOrderId ||
        (t.refundWxId && r.wx_order_id!==t.refundWxId) || r.refund_fee!==t.amount ||
        r.refund_info?.mch_pay_order!==t.tradeId || r.refund_info?.pay_order!==t.platformId ||
        (r.openid!=null && r.openid!==t.openid)) throw Error('REFUND_DETAILS_MISMATCH')
    const refundWxId=r.wx_order_id
    if (r.status===7) return {outcome:'failed',refundWxId}
    if (r.status===8) {
      const result=await confirmRefund({config,order,attempt,receipt:r,tradeId:t.tradeId,platformId:t.platformId,
        before:t.before,amount:t.amount})
      if (result.acknowledged) return {outcome:t.before+t.amount===t.price?'refunded':'partial',refundWxId}
    }
    return {outcome:'processing',refundWxId}
  }
  return {prepare,inspect}
}
module.exports={createRefundCommands}

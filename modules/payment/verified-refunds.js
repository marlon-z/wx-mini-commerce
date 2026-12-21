'use strict'
const { verifyPaymentOrder } = require('./verify-transaction')
const { successTime } = require('./payment-refund')

// Notification and polling paths share the same provider adapter and use the
// original order snapshot. No calls that initiate refunds are available here.
function createRefundVerifier({ configuration, queryOrder, receiptOrder, ledger, legacy }) {
  const { flagReview, partialReceipt, applyOrder } = legacy

  // The original order can stay at status 5 after individual refunds finish.
  // Verify separate refund receipts against BOTH IDs of this exact payment.
  // Previously verified amounts are merged by refund ID inside the ledger.
  async function refundReceipts(config, order, platform, attempt) {
    const ids = platform.refund_info?.refund_order
    if (platform.status !== 5 || !Array.isArray(ids) || !ids.length) return []
    const known = new Set((attempt.refunds || []).map(item => item.id))
    const unresolved = [...new Set(ids.filter(id => typeof id === 'string' && id &&
      id !== platform.wx_order_id && !known.has(id)))]
    // Bound work per query. Successfully fetched IDs are skipped on subsequent runs.
    const receipts = []
    for (const id of unresolved.slice(0, 3)) {
      const r = await queryOrder(config, order, { wx_order_id: id }).catch(() => null)
      if (r && r.env_type === 1 && r.order_type === platform.order_type + 1 && r.status === 8 &&
          r.wx_order_id === id && r.refund_info?.mch_pay_order === platform.order_id &&
          r.refund_info.pay_order === platform.wx_order_id && Number.isSafeInteger(r.refund_fee) &&
          r.refund_fee > 0 && r.refund_fee <= order.price) receipts.push(r)
    }
    return receipts
  }

  // A fully refunded payment can remain at status 5 even after its separate
  // refund order reaches 8. Only follow a single, server-supplied reference.
  // Multiple refunds or missing/conflicting evidence remain under review.
  async function confirmedFullRefund(config, order, payment) {
    const ids = payment.refund_info && payment.refund_info.refund_order
    if (payment.status !== 5 || payment.left_fee !== 0 || ![0, 7].includes(payment.order_type) ||
        payment.env_type !== 1 || !Array.isArray(ids) || ids.length !== 1 ||
        typeof ids[0] !== 'string' || !ids[0] || ids[0] === payment.wx_order_id) return null
    const refund = await queryOrder(config, order, { wx_order_id: ids[0] }).catch(() => null)
    const origin = refund && refund.refund_info
    if (!origin || refund.status !== 8 || refund.order_type !== payment.order_type + 1 || refund.env_type !== payment.env_type ||
        refund.wx_order_id !== ids[0] || refund.refund_fee !== order.price ||
        origin.mch_pay_order !== payment.order_id || origin.pay_order !== payment.wx_order_id) return null
    return refund
  }

  async function syncRefundEvent(openid, event) {
    const { MchOrderId, WxOrderId, MchRefundId, WxRefundId, RefundFee, RetCode, OpenId } = event
    if (!Number.isSafeInteger(RetCode)) return { acknowledged: false, state: 'invalid', reason: 'refund_code' }
    if (!Number.isSafeInteger(RefundFee) || RefundFee <= 0) return { acknowledged: false, state: 'invalid', reason: 'refund_fee' }
    if (!MchOrderId || !WxOrderId || (!MchRefundId && !WxRefundId) || !OpenId) {
      return { acknowledged: false, state: 'invalid', reason: 'refund_identifier' }
    }
    if (openid && openid !== OpenId) return { acknowledged: false, state: 'invalid' }
    const { order, attempt } = await receiptOrder(OpenId, MchOrderId)
    if (!order) return { acknowledged: false, state: 'unknown' }
    const owner = attempt || order
    if ((event.Env !== undefined && order.env !== event.Env) || (owner.platformId && owner.platformId !== WxOrderId) ||
        RefundFee > order.price) return { acknowledged: false, state: 'invalid' }
    const settled = attempt ? attempt.refundSettled : order.state === 'refunded' && !order.reviewReason
    const at = successTime(event, owner.paidAt, Date.now())
    const recorded = owner.refunds?.some(r => r.id === (WxRefundId || MchRefundId) && r.refundedAt)
    if (settled && (!at || recorded || owner.refundedAt)) {
      return { acknowledged: true, state: 'refunded' }
    }
    if (!attempt && RetCode !== 0 && order.state !== 'refunded') return { acknowledged: true, state: 'refund_failed' }
    const config = configuration()
    if (!config || config.env !== order.env || (order.appid && order.appid !== config.appId)) {
      return { acknowledged: false, state: order.state }
    }

    // Refund and payment are separate orders. Verify the refund and match it to
    // the original payment reported in the notification before changing rights.
    const refund = { ...await queryOrder(config, order, WxRefundId ? { wx_order_id: WxRefundId } : { order_id: MchRefundId }) }
    delete refund.refundedAt
    const origin = refund.refund_info
    if (![1, 8].includes(refund.order_type) || refund.refund_fee !== RefundFee ||
        (origin && origin.mch_pay_order && origin.mch_pay_order !== MchOrderId) ||
        (origin && origin.pay_order && origin.pay_order !== WxOrderId) ||
        (WxRefundId && refund.wx_order_id !== WxRefundId) || (MchRefundId && refund.order_id !== MchRefundId)) {
      throw new Error('REFUND_DETAILS_MISMATCH')
    }
    const reviewRefund = (code, evidence) => attempt
      ? ledger.review(order, order._id, MchOrderId, code, evidence)
      : flagReview(order, MchOrderId, code, evidence)
    if (attempt && (refund.env_type !== 1 || !origin ||
        origin.mch_pay_order !== MchOrderId || origin.pay_order !== WxOrderId)) throw Error('REFUND_DETAILS_MISMATCH')
    if (settled && refund.status !== 8) return { acknowledged: false, state: order.state }
    if (refund.status === 7) {
      await reviewRefund('REFUND_FAILED', { refundStatus: 7, refundId: refund.wx_order_id || refund.order_id })
      if (RetCode !== 0) return { acknowledged: true, state: 'refund_failed' }
    }
    if (RetCode !== 0 || refund.status !== 8) return { acknowledged: false, state: order.state }

    return confirmRefund({config,order,attempt,receipt:refund,tradeId:MchOrderId,platformId:WxOrderId,
      amount:RefundFee,event})
  }

  // Both callers have queried and matched a successful refund receipt. Bind it
  // to the original payment before passing either proof to the same ledger.
  async function confirmRefund({config,order,attempt,receipt,tradeId:MchOrderId,platformId:WxOrderId,
    amount:RefundFee,event,before=0}) {
    const refund={...receipt},origin=refund.refund_info
    delete refund.refundedAt
    const settled = attempt ? attempt.refundSettled : order.state === 'refunded' && !order.reviewReason
    const platform = await queryOrder(config, order, { order_id: MchOrderId })
    verifyPaymentOrder(platform, MchOrderId, attempt ? { ...order, platformId: attempt.platformId } : order, WxOrderId)
    if (attempt && (platform.env_type !== 1 || (attempt.orderType != null && attempt.orderType !== platform.order_type))) throw Error('REFUND_DETAILS_MISMATCH')
    if (refund.order_type !== platform.order_type + 1 || platform.paid_fee !== order.price ||
        !Number.isSafeInteger(platform.left_fee) || platform.left_fee < 0 ||
        platform.paid_fee - platform.left_fee < before + RefundFee) return { acknowledged: false, state: order.state }
    // Only bind a timestamp after both signed lookups match the notification.
    const paidAt=(attempt||order).paidAt || platform.paid_time*1000
    const success = event ? successTime(event,paidAt,Date.now()) :
      Number.isSafeInteger(refund.paid_time) && refund.paid_time*1000>=paidAt &&
      refund.paid_time*1000<=Date.now() ? refund.paid_time*1000 : 0
    if (success && refund.env_type === 1 && platform.env_type === 1 &&
        origin?.mch_pay_order === MchOrderId && origin.pay_order === WxOrderId) {
      refund.refundedAt = success
    }
    if (attempt) {
      if (![5, 8].includes(platform.status) || platform.left_fee >= order.price) return { acknowledged: false, state: 'refund_pending' }
      const result = await ledger.settle(order, order._id, MchOrderId, platform, { refunds: [refund] })
      return { acknowledged: !!result.refundConfirmed || (result.verified !== false && !result.refundPending &&
        (result.state === 'refunded' || result.state === 'delivered')), state: result.state }
    }
    if (settled) {
      await legacy.recordRefundTime(order, MchOrderId, refund)
      return { acknowledged: true, state: 'refunded' }
    }
    if (platform.left_fee > 0) {
      await partialReceipt(order, MchOrderId, platform, refund)
      await legacy.recordRefundTime(order, MchOrderId, refund)
      return { acknowledged: true, state: 'partially_refunded' }
    }
    if (![5, 8].includes(platform.status)) return { acknowledged: false, state: order.state }
    const state = await applyOrder(MchOrderId, platform, { refund })
    if (state === 'refunded') await legacy.recordRefundTime(order, MchOrderId, refund)
    return { acknowledged: state === 'refunded', state }
  }

  return { refundReceipts, confirmedFullRefund, syncRefundEvent, confirmRefund }
}

module.exports = { createRefundVerifier }

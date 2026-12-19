'use strict'

// XPay paid_time is seconds. Every comparison with the local snapshot uses
// UTC milliseconds. Price and fee fields stay in integer CNY fen.
const validAmount = (payment, row) => payment.paid_fee === row.price &&
  (payment.order_fee === undefined || payment.order_fee === row.price)
function matchesProduct(p, row) {
  if (!p.biz_meta) return true
  try {
    const meta = JSON.parse(p.biz_meta)
    return meta?.attach === undefined || meta.attach === row.cardId
  } catch (_) { return false }
}

function verifyPaymentOrder(platform, orderId, order, platformId) {
  if (platform.order_id !== orderId || ![0, 7].includes(platform.order_type) ||
      !Number.isInteger(platform.status) ||
      (order.platformId && platform.wx_order_id !== order.platformId) ||
      (platformId && platform.wx_order_id !== platformId) ||
      ([2, 3, 4, 5, 8].includes(platform.status) && (!platform.wx_order_id || platform.paid_fee !== order.price))) {
    throw new Error('PAYMENT_DETAILS_MISMATCH')
  }
}

// During a recovery, two independently signed queries must prove the same
// unrefunded cash purchase, including the product and transaction identity.
function deliveryEvidence(row, tradeId, a, p, now) {
  if (p.order_id !== tradeId || p.status !== 3 || ![0, 7].includes(p.order_type) || p.env_type !== 1 ||
      p.order_fee !== row.price || p.left_fee !== row.price || p.paid_fee !== row.price ||
      p.provide_time || p.refund_info || p.refund_fee ||
      ![p.wx_order_id, p.channel_order_id, p.wxpay_order_id].every(s => typeof s === 'string' && !!s.trim()) ||
      !Number.isSafeInteger(p.paid_time) || p.paid_time * 1000 < a.createdAt - 60000 ||
      p.paid_time * 1000 > now) return false
  try { return JSON.parse(p.biz_meta).attach === row.cardId } catch (_) { return false }
}

// Revalidate inside the write transaction using the fresh receipt and attempt.
function verifySettlement(row, tradeId, a, p, prev, now) {
  const reversal = p.status === 5 || p.status === 8
  const paidAt = p.paid_time * 1000
  if (p.order_id !== tradeId || !validAmount(p, row) || typeof p.wx_order_id !== 'string' ||
      !p.wx_order_id.trim() || !matchesProduct(p, row) ||
      ![0, 7].includes(p.order_type) || p.env_type !== 1 || (a.orderType != null && a.orderType !== p.order_type) ||
      (p.wxpay_order_id && (typeof p.wxpay_order_id !== 'string' || p.wxpay_order_id.trim() !== p.wxpay_order_id)) ||
      (a.seenId && p.wx_order_id !== a.seenId) || (a.platformId && a.platformId !== p.wx_order_id) ||
      (prev && prev.platformId !== p.wx_order_id) || (a.transactionId && p.wxpay_order_id && a.transactionId !== p.wxpay_order_id) ||
      (a.channelId && p.channel_order_id && a.channelId !== p.channel_order_id) ||
      ((!reversal || (!prev && p.left_fee > 0)) && (!Number.isSafeInteger(paidAt) || paidAt < a.createdAt - 60000 ||
        paidAt > now + 60000 || a.paidAt && a.paidAt !== paidAt))) throw Error('PAYMENT_DETAILS_MISMATCH')
  return { reversal, paidAt }
}

module.exports = { matchesProduct, verifyPaymentOrder, deliveryEvidence, verifySettlement }

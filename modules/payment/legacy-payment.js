'use strict'
const { verifyPaymentOrder } = require('./verify-transaction')

// Restore and verify protocol-1 orders without allocating a new attempt.
// This path never accepts protocol-2 data, even if its binding is missing.
function createLegacySync({ store, ledger, checkout, schedule, ownedOrder, configuration, queryOrder,
  ack, acknowledged, ackGrace, liveReviewGrace, confirmedFullRefund }) {
  const { db, doc } = store
  const { commitOrder, updateOrder, flagReview, partialReceipt, verifiableCashOrder,
    blocksDelivery, observed, disputed } = ledger

  async function recheckCashOrder(config, order, id, first, delivery) {
    // Preserve payment evidence even if the second request times out. A race
    // with a push or another poll must not overwrite the winning transaction.
    if (!order.platformId) {
      const pinned = await updateOrder(order, id, current =>
        current.openid === order.openid && current.appid === order.appid &&
        verifiableCashOrder(current, id, first, Date.now()) &&
        { platformId: first.wx_order_id, updatedAt: Date.now() })
      if (!pinned) {
        const latest = await ownedOrder(order.openid, id)
        if (latest && latest.platformId === first.wx_order_id && latest.state === 'delivered' && !blocksDelivery(latest)) {
          if (delivery) await deliveryAck(latest, id, config, true)
          return observed(latest)
        }
        // Another verifier just pinned this same payment. Keep the client's
        // short confirmation retries instead of starting another double lookup.
        if (latest && latest.platformId === first.wx_order_id && verifiableCashOrder(latest, id, first, Date.now())) {
          return { state: 'pending' }
        }
        return { state: 'pending', verified: false }
      }
      order = pinned
    }
    const second = await queryOrder(config, order, { wx_order_id: order.platformId })
    if (!verifiableCashOrder(order, id, second, Date.now()) ||
        ['channel_order_id', 'wxpay_order_id', 'paid_time', 'create_time', 'biz_meta'].some(k => first[k] !== second[k])) {
      if (order.reviewReason) return disputed(order)
      if (Date.now() - first.paid_time * 1000 >= liveReviewGrace) return flagReview(order, id, 'DELIVERY_STALLED')
      return { state: 'pending', verified: false }
    }
    return commitOrder(id, second, { rechecked: order, delivery: !!delivery })
  }

  async function deliveryAck(order, orderId, config, normal) {
    if (normal) {
      if (order.needsDeliveryAck || order.reviewReason) {
        // A healthy status 4 or verified push can resume the schedule after
        // transient failures. Keep the schedule of a healthy order intact.
        await updateOrder(order, orderId, row => !blocksDelivery(row) && acknowledged())
      }
      return
    }
    // A client query can win the race with the normal push. Only compensate
    // after a fresh signed lookup and a grace period with no successful push.
    const now = Date.now()
    if (!order.needsDeliveryAck || now - order.startsAt < ackGrace || order.ackLeaseUntil > now) return
    const claimed = await updateOrder(order, orderId, row => !blocksDelivery(row) && row.needsDeliveryAck && !(row.ackLeaseUntil > now) &&
      { ackLeaseUntil: now + 30000 })
    if (!claimed) return
    try {
      await ack(config, orderId)
    } catch (_) {
      // The grant and retry schedule were committed together. A timeout must
      // neither undo delivery nor invite the user to pay a second time.
      return
    }
    await updateOrder(claimed, orderId, row => !blocksDelivery(row) && row.ackLeaseUntil === claimed.ackLeaseUntil && acknowledged())
  }

  // A response lost after reserving an order, but before invoking the native
  // cashier, can leave no platform record. Alert once. The client cannot turn
  // a failed lookup into a cancellation, even after repeated attempts.
  async function missingLiveOrder(order, id, options, queryStarted) {
    if (order.state !== 'pending' || blocksDelivery(order) || order.platformOrderSeen || checkout.hasPaymentEvidence(order)) {
      if (order.reviewReason) return disputed(order)
      throw new Error('XPAY_ORDER_NOT_FOUND')
    }
    if (order.cancelVerifiedAt) return { state: 'closed', cancelled: true }
    if (queryStarted - order.createdAt < liveReviewGrace) return { state: 'pending', verified: false }
    if (options.fromTimer && order.reviewReason === 'PAYMENT_RECORD_MISSING' && order.missingReview &&
        await checkout.releaseReviewedMissing(order, id, queryStarted)) {
      return { state: 'closed', cancelled: true }
    }
    return flagReview(order, id, 'PAYMENT_RECORD_MISSING')
  }

  return async function syncLegacyOrder(order, orderId, options = {}, delivery) {
    if (order.protocol === 2 || order.env !== 0) return { state: 'unknown', verified: false }
    if (order.state === 'refunded' && !order.reviewReason) return observed(order)
    const config = configuration()
    if (!config || config.env !== order.env || (order.appid && order.appid !== config.appId)) {
      return { ...observed(order), verified: false }
    }
    const queryStarted = Date.now()
    let platform
    try {
      platform = await queryOrder(config, order, { order_id: orderId })
    } catch (error) {
      if (error.message !== 'XPAY_ORDER_NOT_FOUND' || delivery || order.appid !== config.appId) throw error
      return missingLiveOrder(order, orderId, options, queryStarted)
    }
    verifyPaymentOrder(platform, orderId, order)
    if (order.state === 'closed' && [0, 1, 6].includes(platform.status)) return observed(order)
    // Fail closed for conflicting evidence even on a well-formed push.
    // Both ordinary and Apple receipts can expose a refund before the
    // payment status changes. Missing optional fields are not contradictions.
    if ([2, 3].includes(platform.status) &&
        (platform.refund_info || platform.refund_fee || platform.provide_time ||
         (platform.left_fee !== undefined && platform.left_fee !== order.price) ||
         (platform.order_fee !== undefined && platform.order_fee !== order.price))) {
      return { ...observed(order), verified: false, reason: 'payment_conflict' }
    }
    // The push's MchOrderNo is not guaranteed to be the channel reference.
    // Match only identifiers from this signed order. Never replace the
    // internal ID used for deduplication with a value from the notification.
    if (delivery && delivery.paymentInfo) {
      const { MchOrderNo, TransactionId } = delivery.paymentInfo
      if (TransactionId !== undefined && (typeof TransactionId !== 'string' || !TransactionId ||
          TransactionId !== platform.wxpay_order_id)) {
        return { state: 'invalid', reason: 'transaction' }
      }
      if (MchOrderNo !== undefined) {
        if (typeof MchOrderNo !== 'string' || !MchOrderNo.trim()) return { state: 'invalid', reason: 'merchant_format' }
        if (MchOrderNo === platform.wx_order_id) delivery.reference = 'internal'
        else if (MchOrderNo === platform.channel_order_id) delivery.reference = 'channel'
        else {
          // An unfamiliar receipt number alone proves nothing. Require the
          // exact WeChat Pay transaction and independently verify the cash
          // purchase by both IDs before first fulfillment.
          if (!TransactionId) return { state: 'invalid', reason: 'merchant_order' }
          delivery.reference = 'transaction'
          if (verifiableCashOrder(order, orderId, platform, Date.now())) {
            return recheckCashOrder(config, order, orderId, platform, delivery)
          }
          if (order.state !== 'delivered' || !order.platformId || ![2, 3, 4].includes(platform.status)) {
            return { state: 'invalid', reason: 'merchant_order' }
          }
        }
      }
    }
    const { status, left_fee: left } = platform
    if (order.appid === config.appId && order.state === 'pending' &&
        !order.platformOrderSeen && [0, 1].includes(status)) {
      // Once WeChat has seen the order, a later lookup failure is ambiguous.
      await doc(db, 'orders', orderId).update({ data: { platformOrderSeen: true } })
    }
    if (status === 5 || status === 8) {
      if (left === 0) {
        const refund = await confirmedFullRefund(config, order, platform)
        return commitOrder(orderId, platform, { refund })
      }
      if (Number.isSafeInteger(left) && left > 0 && left < order.price) {
        return partialReceipt(order, orderId, platform)
      }
      return flagReview(order, orderId, 'REFUND_AMOUNT_MISMATCH', { refundStatus: status })
    }
    if (status === 7) return flagReview(order, orderId, 'REFUND_FAILED', { refundStatus: status })
    if (order.state === 'refunded') return flagReview(order, orderId, 'REFUND_STATE_MISMATCH')
    // An expired polling schedule alone is not a dispute. A fresh signed
    // unpaid result can resume cancellation, but cannot erase conflicting facts.
    const exhausted = ['RECONCILIATION_REQUIRED', 'PAYMENT_RECORD_MISSING'].includes(order.reviewReason)
    if ([0, 1, 6].includes(status) && order.state === 'pending' &&
        (checkout.hasRefundEvidence(order) || (order.reviewReason && !exhausted))) {
      return disputed(order)
    }
    if ([0, 1, 6].includes(status) && order.state === 'pending' && checkout.hasPaymentEvidence(order)) {
      return flagReview(order, orderId, 'DELIVERY_STALLED')
    }
    if (status === 6 || (status === 0 && options.cancelled === true)) {
      if (order.state !== 'pending') return flagReview(order, orderId, 'CLOSED_AFTER_DELIVERY')
      const closed = await updateOrder(order, orderId, () => ({
        state: 'closed', updatedAt: Date.now(), needsDeliveryAck: false, reviewReason: '', ...schedule('terminal')
      }))
      return closed ? { state: 'closed' } : { state: order.state, verified: false }
    }
    if (status === 0 || status === 1) {
      if (order.state !== 'pending') return flagReview(order, orderId, 'UNPAID_AFTER_DELIVERY')
      if ((options.cancelled === true && !order.cancelRequestedAt) ||
          (exhausted && (options.cancelled === true || order.cancelRequestedAt))) {
        const recorded = await updateOrder(order, orderId, current => ({
          cancelRequestedAt: current.cancelRequestedAt || Date.now(),
          ...(exhausted ? { reviewReason: '', ...schedule('pending') } : {})
        }))
        if (!recorded) return { state: order.state, verified: false }
      }
      return options.cancelled === true || options.checkUnpaid === true
        ? { state: 'pending', unpaid: true } : { state: 'pending' }
    }
    if (status === 4 && order.state !== 'delivered') return flagReview(order, orderId, 'PLATFORM_DELIVERY_MISMATCH')
    if (![2, 3, 4].includes(status)) return flagReview(order, orderId, 'UNKNOWN_PLATFORM_STATUS')
    if (blocksDelivery(order)) return disputed(order)
    if (status === 3 && !delivery) {
      // A signed status 2 may have already committed the grant and queued
      // its acknowledgement before WeChat moved to 3. Retry only the receipt
      // for that same full-price cash order. Never reissue the entitlement.
      if (order.state === 'delivered' && order.needsDeliveryAck === true &&
          order.appid === config.appId && order.platformId && platform.env_type === 1 &&
          platform.order_type === 0 && !platform.provide_time &&
          platform.order_fee === order.price && left === order.price) {
        await deliveryAck(order, orderId, config, false)
        return observed(order)
      }
      if (verifiableCashOrder(order, orderId, platform, Date.now())) {
        return recheckCashOrder(config, order, orderId, platform)
      }
      // Insufficient evidence: pin the ID and escalate only after the grace period.
      if (order.state === 'pending' || order.needsDeliveryAck) {
        const paid = platform.paid_time * 1000
        const since = Number.isSafeInteger(paid) && paid >= order.createdAt - 60000 && paid <= queryStarted
          ? paid : order.createdAt
        if (queryStarted - since >= liveReviewGrace) {
          return flagReview(order, orderId, 'DELIVERY_STALLED', { platformId: platform.wx_order_id })
        }
        // Pin the paid platform ID on the first observation, before the alert
        // deadline. An older unpaid response must not cancel a paid order.
        if (!order.platformId) await updateOrder(order, orderId, () => ({
          platformId: platform.wx_order_id, updatedAt: Date.now()
        }))
      }
      return observed(order)
    }
    if (order.state === 'delivered') {
      await deliveryAck(order, orderId, config, !!delivery || status === 4)
      return { state: 'delivered' }
    }
    return commitOrder(orderId, platform, { delivery: !!delivery })
  }
}

module.exports = { createLegacySync }

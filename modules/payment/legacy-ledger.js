'use strict'
const { matchesProduct } = require('./verify-transaction')
const { datedReceipts, resolveRefund } = require('./payment-refund')

// Historical single-trade orders have neither an attempt row nor a grants
// tradeId. Keep their compare-and-set rules isolated from the current ledger.
function createLegacyLedger({ store, checkout, schedule, acknowledged, afterRefund, canRecover }) {
  const { db, doc, read, key, recalculate } = store

  // These reasons describe a missing response or push, not a financial dispute.
  // Only a new verified payment can supersede one, never an old client callback.
  function blocksDelivery(order) {
    return checkout.hasRefundEvidence(order) || (order.reviewReason &&
      !['RECONCILIATION_REQUIRED', 'PAYMENT_RECORD_MISSING', 'DELIVERY_STALLED'].includes(order.reviewReason))
  }

  function observed(order) {
    if (order && order.state === 'refunded') return { state: 'refunded', refundPending: !!order.reviewReason }
    return { state: order && order.state }
  }

  function disputed(order) {
    return { ...observed(order), verified: false, reviewReason: order.reviewReason || 'REFUND_STATE_MISMATCH' }
  }

  // The first foreground poll can already see "delivering". Do not wait for
  // a timer or a push when both signed lookups can prove a live cash purchase.
  function verifiableCashOrder(order, id, payment, now) {
    if (order.env !== 0 || !canRecover(order) ||
        order.state !== 'pending' || !Number.isSafeInteger(order.createdAt) ||
        (order.reviewReason && (order.reviewReason !== 'DELIVERY_STALLED' ||
          !Number.isSafeInteger(order.reviewOpenedAt) || order.reviewOpenedAt < order.createdAt ||
          order.reviewOpenedAt > now || payment.paid_time * 1000 > order.reviewOpenedAt)) ||
        order.cancelVerifiedAt || order.cancelRequestedAt || order.paidAt || order.startsAt ||
        order.needsDeliveryAck || order.ackLeaseUntil || checkout.hasRefundEvidence(order) ||
        !order.productId ||
        payment.status !== 3 || payment.order_type !== 0 || payment.env_type !== 1 ||
        payment.order_id !== id || (order.platformId && payment.wx_order_id !== order.platformId) ||
        ![payment.wx_order_id, payment.channel_order_id, payment.wxpay_order_id].every(v => typeof v === 'string' && v.trim()) ||
        payment.provide_time || payment.refund_info || payment.refund_fee ||
        payment.order_fee !== order.price || payment.paid_fee !== order.price || payment.left_fee !== order.price ||
        !Number.isSafeInteger(payment.paid_time) || payment.paid_time <= 0 ||
        payment.paid_time * 1000 > now || payment.paid_time * 1000 < order.createdAt - 60000) return false
    try { return JSON.parse(payment.biz_meta).attach === order.cardId } catch (_) { return false }
  }

  // Only a server-to-server order query can supply these facts.
  async function commitOrder(orderId, platform, { delivery = false, refund = null, rechecked = null } = {}) {
    return db.runTransaction(async tx => {
      const orderRef = doc(tx, 'orders', orderId)
      const order = await read(orderRef)
      if (!order || order.protocol === 2) return observed(order)
      if (order.env !== 0 || (platform.env_type !== undefined && platform.env_type !== 1)) {
        throw new Error('PAYMENT_DETAILS_MISMATCH')
      }
      if (order.state === 'closed' && ![2, 3, 5, 8].includes(platform.status)) return observed(order)
      const now = Date.now()
      const refunded = (platform.status === 5 && (platform.left_fee === undefined || platform.left_fee === 0)) ||
        (platform.status === 8 && platform.left_fee === 0)
      if (order.state === 'refunded' && (!refunded || !order.reviewReason)) return observed(order)
      if (!refunded && ![2, 3, 4].includes(platform.status)) return observed(order)
      if (order.platformId && platform.wx_order_id && order.platformId !== platform.wx_order_id) {
        throw new Error('PAYMENT_DETAILS_MISMATCH')
      }
      // A different lookup can record a partial refund while this payment
      // response is in flight. Recheck the current record inside the grant tx.
      if (!refunded && blocksDelivery(order)) return disputed(order)
      if (!refunded && order.state === 'delivered') {
        // Polling may have won while the verified push was in flight.
        if (delivery && (order.needsDeliveryAck || order.reviewReason)) await orderRef.update({ data: acknowledged(now) })
        return observed(order)
      }
      if (refunded) {
        // Status 5 is merchant-side debit. Keep checking until the customer
        // receives the refund (8) or a failed reversal needs human review.
        const settled = !!refund || platform.status === 8
        if (order.state === 'refunded' && !settled) return observed(order)
        await orderRef.update({ data: {
          state: 'refunded', hidden: false, updatedAt: now, needsDeliveryAck: false,
          reviewReason: settled ? '' : 'REFUND_AWAITING_CONFIRMATION',
          refundStatus: platform.status, refundLeftFee: 0, partialRefund: false, pendingRefund: false,
          refundAmount: settled ? order.price : (order.refundAmount || 0),
          ...(platform.wx_order_id ? { platformId: platform.wx_order_id } : {}),
          ...(refund ? { refundId: refund.wx_order_id || refund.order_id, refundReceiptStatus: refund.status } : {}),
          ...schedule(settled ? 'terminal' : 'review', now)
        } })
        if (order.state === 'refunded') return { state: 'refunded', refundPending: false }
      }
      const rightsRef = doc(tx, 'rights', key(order.openid))
      const record = await read(rightsRef)
      const grants = (record && record.grants || []).filter(grant => grant.orderId !== orderId)
      if (!refunded) {
        const platformId = platform.wx_order_id
        const seconds = Number(platform.paid_time)
        const paidAt = seconds < 1e12 ? seconds * 1000 : seconds
        // Some historical receipts omit the optional quote and attachment.
        // A supplied value must still agree with the saved sale.
        if (Number(platform.paid_fee) !== order.price || !platformId ||
            (platform.order_fee !== undefined && platform.order_fee !== order.price) ||
            (order.cardId && !matchesProduct(platform, order)) ||
            !Number.isSafeInteger(paidAt) || paidAt < order.createdAt - 60000 || paidAt > now + 60000) {
          throw new Error('PAYMENT_DETAILS_MISMATCH')
        }
        const uniqueRef = doc(tx, 'transactions', key(order.env, platformId))
        const unique = await read(uniqueRef)
        if (unique && unique.orderId !== orderId) throw new Error('PAYMENT_ORDER_ALREADY_USED')
        if ((!delivery || rechecked) && platform.status === 3) {
          if (unique || (record && (!Array.isArray(record.grants) || record.grants.some(grant => grant.orderId === orderId)))) {
            throw new Error('PAYMENT_DELIVERY_CONFLICT')
          }
          if (!rechecked || !order.platformId || !verifiableCashOrder(order, orderId, platform, now) ||
              ['openid', 'platformId', 'productId', 'createdAt', 'reviewReason', 'reviewOpenedAt', 'updatedAt'].some(k => rechecked[k] !== order[k]) ||
              !await checkout.ownsReservation(tx, order, orderId)) return disputed(order)
        }
        await uniqueRef.set({ data: { orderId } })
        // A delayed first fulfillment must still give the buyer a full card.
        // Historical (already fulfilled) grants retain their original start.
        const startsAt = platform.status === 4 ? paidAt : Math.max(now, paidAt)
        const needsDeliveryAck = !delivery && [2, 3].includes(platform.status)
        grants.push({ orderId, paidAt, startsAt, days: order.days })
        await orderRef.update({ data: {
          state: 'delivered', hidden: false, platformId, paidAt, startsAt, updatedAt: now, needsDeliveryAck,
          ...(rechecked ? { deliveryRecheckedAt: now } : {}),
          reviewReason: '', ...schedule(needsDeliveryAck ? 'ack' : 'delivered', now)
        } })
      }
      const nextRights = { grants, ...recalculate(grants, record) }
      await rightsRef.set({ data: nextRights })
      if (refunded) await afterRefund(tx, order.openid, nextRights, now)
      return refunded ? { state: 'refunded', refundPending: !refund && platform.status !== 8 } : { state: 'delivered' }
    })
  }

  // Preserve the state-only contract used by trusted server-side callers.
  async function applyOrder(orderId, platform, options) {
    return (await commitOrder(orderId, platform, options)).state
  }

  // Network calls happen outside transactions. A stale query must not replace
  // the result of a newer delivery, refund, or manual resolution.
  async function updateOrder(order, orderId, patch) {
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', orderId)
      const current = await read(ref)
      if (!current || current.env !== 0 || current.state !== order.state || current.updatedAt !== order.updatedAt ||
          current.platformId !== order.platformId ||
          current.reviewReason !== order.reviewReason) return null
      const data = patch(current)
      if (!data) return null
      await ref.update({ data })
      return { ...current, ...data }
    })
  }

  async function flagReview(order, id, reviewReason, evidence = {}) {
    const changed = order.reviewReason !== reviewReason
    if (changed || Object.keys(evidence).some(k => order[k] !== evidence[k])) {
      const now = Date.now()
      const saved = await updateOrder(order, id, () => ({
        ...evidence, reviewReason, hidden: false, updatedAt: now, ...(changed ? { reviewOpenedAt: now, ...schedule('review', now) } : {})
      }))
      if (changed && saved) console.warn('[会员订单待复核]', JSON.stringify({ tail: id.slice(-4), reviewReason }))
    }
    return { ...observed(order), verified: false, reviewReason }
  }

  // Protocol 1 already has its single grant. A confirmed partial refund
  // updates its display and monitoring only. Never create a legacy grant here.
  async function partialReceipt(order, id, payment, refund) {
    const amount = order.price - payment.left_fee
    if (order.state !== 'delivered' || !order.platformId || order.platformId !== payment.wx_order_id ||
        (payment.env_type !== undefined && payment.env_type !== 1) ||
        (payment.order_fee !== undefined && payment.order_fee !== order.price) ||
        ![5, 8].includes(payment.status) || !matchesProduct(payment, order) ||
        (order.reviewReason && !['PARTIAL_REFUND', 'REFUND_FAILED', 'REFUND_AMOUNT_MISMATCH',
          'RECONCILIATION_REQUIRED'].includes(order.reviewReason))) {
      return flagReview(order, id, 'PARTIAL_REFUND', { refundStatus: payment.status, refundLeftFee: payment.left_fee })
    }
    const linked = refund?.refund_info?.mch_pay_order === id && refund.refund_info.pay_order === order.platformId
    const now = Date.now()
    const saved = await updateOrder(order, id, current => {
      // Merge only individually verified receipts. One partial receipt must
      // never stand for a different or still pending cumulative debit.
      const merged = linked && resolveRefund({ price: current.price, entry: { refundAmount: 0, ...current },
        prior: current.refunds, payment, refunds: [refund], now })
      if (merged?.conflict) throw Error('REFUND_DETAILS_MISMATCH')
      const confirmed = payment.status === 8 || merged?.entry?.pendingRefund === false
      const pendingRefund = !confirmed
      if (amount < (current.refundAmount || 0) || (current.refundAmount === amount && !current.pendingRefund) ||
          (pendingRefund && current.pendingRefund && current.refundLeftFee === payment.left_fee &&
            (!merged?.entry || merged.evidence.refunds.length === (current.refunds?.length || 0)))) return null
      const refundAmount = confirmed ? amount : Math.max(current.refundAmount || 0, merged?.entry?.refundAmount || 0)
      return { updatedAt: now, refundStatus: payment.status, refundLeftFee: payment.left_fee,
        partialRefund: refundAmount > 0, refundAmount, pendingRefund, hidden: false, needsDeliveryAck: false,
        ...(merged?.entry ? legacyDates(merged.evidence.refunds, merged.entry.refundDates, refundAmount, pendingRefund) : {}),
        ...(refund ? { refundId: refund.wx_order_id || refund.order_id } : {}),
        reviewReason: '', ...schedule(confirmed ? 'delivered' : 'review', now) }
    })
    return observed(saved || order)
  }

  function legacyDates(refunds, dates, amount, pending) {
    const refundDates = dates.map(({ at, amount }) => ({ at, amount }))
    const total = refundDates.reduce((sum, r) => sum + r.amount, 0)
    return { refunds, refundDates, refundTimesComplete: total === amount && !pending }
  }

  // Protocol 1 has no attempt document. Keep dates alongside its original
  // single-payment record without touching its grant, state or retry policy.
  async function recordRefundTime(order, id, refund) {
    if (!refund.refundedAt) return
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', id)
      const row = await read(ref)
      if (!row || row.protocol || row.env !== 0 || row.appid !== order.appid || row.openid !== order.openid ||
          row.platformId !== refund.refund_info?.pay_order || row.refundedAt ||
          row.pendingRefund || row.reviewReason || !['refunded', 'delivered'].includes(row.state)) return
      const dates = datedReceipts(row.refunds, refund, row.paidAt, row.refundAmount, Date.now())
      if (!dates) return
      await ref.update({ data: { ...legacyDates(dates.refunds, dates.refundDates, row.refundAmount, false),
        updatedAt: Date.now() } })
    })
  }

  return { applyOrder, commitOrder, updateOrder, flagReview, partialReceipt, recordRefundTime, verifiableCashOrder,
    blocksDelivery, observed, disputed }
}

module.exports = { createLegacyLedger }

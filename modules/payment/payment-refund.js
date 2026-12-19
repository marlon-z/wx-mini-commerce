'use strict'

// This optional field dates an independently verified refund. It is never
// used as proof of payment, as the refund amount or as a reason to revoke.
function successTime(event, paidAt, now) {
  const seconds = value => typeof value === 'string' && /^[1-9]\d{9}$/.test(value) ? Number(value) : value
  const end = seconds(event.RefundSuccTimestamp)
  const start = seconds(event.RefundStartTimestamp)
  if (event.RetCode !== 0 || !Number.isSafeInteger(end) || end < 1000000000 ||
      !Number.isSafeInteger(paidAt) || paidAt <= 0 || end * 1000 < paidAt || end * 1000 > now ||
      (start != null && (!Number.isSafeInteger(start) || start < 0 || start > end))) return 0
  return end * 1000
}

// A query can settle before the notification arrives. Only add the missing
// date of the same verified receipt, within the amount already confirmed.
function datedReceipts(prior = [], refund, paidAt, amount, now) {
  const id = refund?.wx_order_id || refund?.order_id
  const at = refund?.refundedAt
  const fee = refund?.refund_fee
  if (!id || !Number.isSafeInteger(at) || !paidAt || at < paidAt || at > now ||
      !Number.isSafeInteger(amount) || !Number.isSafeInteger(fee) || fee <= 0 || fee > amount) return null
  const old = prior.find(r => r.id === id)
  if (old && (old.amount !== fee || old.refundedAt)) return null
  const dated = { id, amount: fee, refundedAt: at }
  const refunds = old ? prior.map(r => r.id === id ? { ...r, refundedAt: at } : r) : [...prior, dated]
  if (refunds.reduce((sum, r) => sum + r.amount, 0) > amount) return null
  const refundDates = receiptDates(refunds)
  return { refunds, refundDates }
}

function receiptDates(items) {
  return items.filter(r => r.refundedAt).map(r => ({ id: r.id, at: r.refundedAt, amount: r.amount }))
}

// Input is the verified original payment and its bound successful refunds.
// left_fee is the remaining balance in fen. A delayed partial receipt cannot
// confirm a newer full reversal. Never guess a missing settlement date.
function resolveRefund({ price, entry, prior = [], payment, refunds = [], now }) {
  const left = payment.left_fee
  if (!Number.isSafeInteger(left) || left < 0 || left >= price || ![5, 8].includes(payment.status)) {
    throw Error('REFUND_DETAILS_MISMATCH')
  }
  const amount = price - left
  if (amount < entry.refundAmount) return { unchanged: true }
  const receipts = new Map(prior.map(r => [r.id, r]))
  for (const refund of refunds) {
    const id = refund.wx_order_id || refund.order_id
    const fee = refund.refund_fee
    const previous = receipts.get(id)
    if (!id || !Number.isSafeInteger(fee) || fee <= 0 || fee > price || previous && previous.amount !== fee) {
      throw Error('REFUND_DETAILS_MISMATCH')
    }
    const at = refund.refundedAt
    const dated = Number.isSafeInteger(at) && at <= now && at >= entry.paidAt
    const refundedAt = previous?.refundedAt || (dated ? at : undefined)
    receipts.set(id, { id, amount: fee, ...(refundedAt ? { refundedAt } : {}) })
  }
  const items = [...receipts.values()]
  const confirmedTotal = items.reduce((sum, r) => sum + r.amount, 0)
  if (confirmedTotal > amount) return { conflict: true }
  if (amount === entry.refundAmount && !entry.pendingRefund) return { unchanged: true }
  const confirmed = payment.status === 8 || confirmedTotal === amount
  const refunded = confirmed && left === 0
  return {
    entry: {
      refundAmount: confirmed ? amount : Math.max(entry.refundAmount, confirmedTotal),
      pendingRefund: !confirmed, refunded, needsDeliveryAck: false, ackLeaseUntil: 0,
      refundDates: receiptDates(items)
    },
    evidence: { refundStatus: payment.status, refundSettled: refunded, refundLeftFee: left, refunds: items }
  }
}

module.exports = { resolveRefund, successTime, datedReceipts }

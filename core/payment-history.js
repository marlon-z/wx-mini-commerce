'use strict'

// Shared, read-only interpretation for customer history and administrative
// reporting. A status hint can be rendered but never creates a payment receipt.
function statusOf(row, state) {
  // When the first payment was refunded, a second disputed charge is still
  // outstanding. Do not claim the whole order was refunded or is refunding.
  if (row.pendingRefund) return 'refunding'
  if (row.awaitingTradeIds?.length && state !== 'delivered') return 'verifying'
  if (row.reviewReason === 'MULTIPLE_PAYMENTS' && state !== 'delivered') return 'paid'
  if (state === 'refunded') return row.reviewReason ? 'refunding' : 'refunded'
  if (row.reviewReason === 'REFUND_AWAITING_CONFIRMATION') return 'refunding'
  if (state === 'delivered') return 'success'
  if (row.paymentVerifiedAt || row.paidTradeId || row.paidAt || row.reviewReason === 'PARTIAL_REFUND') return 'paid'
  if (state === 'closed') return row.closeReason === 'expired' ? 'expired' : 'closed'
  if (row.submittedAt) return 'verifying'
  return 'unpaid'
}

function paymentHistory(row) {
  const state = row.state === 'pending' && row.cancelVerifiedAt ? 'closed' : row.state
  const status = statusOf(row, state)
  const partialHint = row.reviewReason === 'PARTIAL_REFUND' && Number.isSafeInteger(row.refundLeftFee) &&
    row.refundLeftFee > 0 && row.refundLeftFee < row.price ? row.price - row.refundLeftFee : 0
  const hasPayments = Array.isArray(row.payments)
  const pending = status === 'refunding'
  const refunded = status === 'refunded'
  const paid = status === 'success' || refunded || !!row.paidAt
  const legacyCharge = !hasPayments && row.platformId &&
    (row.paidAt || row.paymentVerifiedAt || state === 'delivered' || state === 'refunded')
  const charges = hasPayments ? row.payments : !legacyCharge ? [] : [{
    tradeId: row.paidTradeId || row._id, platformId: row.platformId, paidAt: row.paidAt, startsAt: row.startsAt,
    granted: state === 'delivered', refunded, refundAmount: row.refundAmount ?? (refunded ? row.price : 0),
    pendingRefund: pending, needsDeliveryAck: !!row.needsDeliveryAck, orderType: row.orderType, refundedAt: row.refundedAt,
    ...(row.protocol !== 2 && Array.isArray(row.refunds) ? { refunds: row.refunds } : {})
  }]
  // Old snapshots without verified receipt identities can still have user-facing
  // state. Never convert a disputed amount into a confirmed financial event.
  const paidCount = row.paidCount ?? (hasPayments ? charges.length : paid ? 1 : 0)
  const paidAmount = row.paidAmount ?? paidCount * row.price
  const refundAmount = row.refundAmount ?? (hasPayments
    ? charges.reduce((n, p) => n + (p.refundAmount || 0), 0)
    : refunded ? row.price : partialHint)
  return { state, status, paidCount, paidAmount, refundAmount, charges }
}

module.exports = { paymentHistory }

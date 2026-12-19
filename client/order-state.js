const { countdown, deadline, remaining } = require('./checkout-deadline')

const STATUSES = ['unpaid', 'verifying', 'closed', 'expired', 'paid', 'success', 'refunding', 'refunded']

// Legacy history remains readable during a staged rollout. Its state alone
// never enables a write. Only the server can mark a payment as verified.
function displayStatus(row) {
  if (row.pendingRefund === true) return 'refunding'
  if (STATUSES.includes(row.status)) return row.status
  if (row.reviewReason === 'REFUND_AWAITING_CONFIRMATION') return 'refunding'
  if (row.state === 'refunded') return 'refunded'
  if (row.state === 'delivered') return 'success'
  if (row.state === 'closed') return row.closeReason === 'expired' ? 'expired' : 'closed'
  if (row.state === 'pending') return row.paymentVerifiedAt ? 'paid' : 'unpaid'
  return ''
}

function orderState(row, now = Date.now()) {
  const status = displayStatus(row)
  const unpaid = status === 'unpaid'
  const partialRefund = row.partialRefund === true
  const review = !!row.reviewReason && row.reviewReason !== 'REFUND_AWAITING_CONFIRMATION' &&
    !(partialRefund && row.reviewReason === 'PARTIAL_REFUND')
  const paidCount = Number.isSafeInteger(row.paidCount) && row.paidCount > 0 ? row.paidCount : 0
  const due = unpaid && deadline(row) > 0 && remaining(row, now) === 0
  const checking = review || status === 'verifying' || !!row.checking || !status || (unpaid && (!row.status || due))
  const current = status === row.status && Number.isSafeInteger(row.version)
  const allowed = current && !checking
  const payable = allowed && unpaid && remaining(row, now) > 0
  const canResume = payable && row.canResume === true
  const canReplace = payable && row.canReplace === true
  // Older responses can grant only the limited close action.
  const canClose = current && unpaid && remaining(row, now) > 0 &&
    row.state === 'pending' && !row.paidAt && !row.paymentVerifiedAt && !row.needsDeliveryAck &&
    !row.refundAmount && !row.reviewReason && (checking
      ? row.protocol === 2 && row.canRequestClose === true
      : row.canClose === true)
  const canHide = allowed && ['success', 'refunded', 'closed', 'expired'].includes(status) &&
    !row.needsDeliveryAck && row.canHide === true
  const timer = canResume || canReplace ? countdown(row, now) : ''
  const urgent = !!timer && remaining(row, now) <= 300000
  const group = ['paid', 'success', 'refunding', 'refunded'].includes(status) ? 'paid' : 'unpaid'
  // A completed order may have another payment still awaiting verification.
  const refreshable = ['verifying', 'paid', 'refunding'].includes(status) ||
    (checking && !review && (unpaid || status === 'success'))
  return {
    status, group, paidCount, partialRefund, review, checking, due, countdown: timer, urgent,
    canResume, canReplace, canClose, canHide, refreshable
  }
}

function isSettled(row) {
  return !row.reviewReason && !row.checking && ['success', 'refunded', 'closed', 'expired'].includes(row.status)
}

function doneWatching(watch, row) {
  return !row || !!row.reviewReason || isSettled(row) ||
    (watch.tradeId && watch.tradeId !== row.tradeId) ||
    !!(watch.recheckAt && (row.canResume || row.canReplace || row.status !== 'unpaid'))
}

module.exports = { orderState, isSettled, doneWatching }

const { validOrderId } = require('./order-ids')
// Query only due orders. Keep a few sparse checks after delivery in case the
// refund push is missed. Never stop reconciling just because sales are paused.
const minute = 60000
const day = 1440 * minute
const intervals = {
  pending: [minute, 5 * minute, 15 * minute, 60 * minute, 6 * 60 * minute, day],
  ack: [minute, 5 * minute, 15 * minute, 60 * minute, 6 * 60 * minute, day],
  review: [5 * minute, 30 * minute, 3 * 60 * minute, day],
  // Check recent merchant refunds on the existing five-minute timer.
  // Keep later checks sparse and preserve the original long-term horizon.
  delivered: [minute, 10 * minute, 60 * minute, day - 71 * minute, 6 * day, 23 * day, 60 * day, 90 * day],
  terminal: []
}

function schedule(kind, now = Date.now(), checkAttempts = 0) {
  const delay = intervals[kind][checkAttempts]
  return { nextCheckAt: delay ? now + delay : 0, checkAttempts }
}

// A provider outage isn't a dispute. Preserve the healthy order's place in
// the refund schedule and bound both the frequency and the per-order counter.
const failureDelays = [15 * minute, 30 * minute, 45 * minute, 6 * 60 * minute, day, 3 * day, 7 * day]
const slowThreshold = 4
function retryDelivery(row, now) {
  const failures = Math.min((row.lookupFailures || 0) + 1, failureDelays.length)
  return { lookupFailures: failures, nextCheckAt: now + failureDelays[failures - 1] }
}

function recoveringDelivery(row) {
  return row.state === 'delivered' && (row.reviewReason === 'RECONCILIATION_REQUIRED' ||
    (!row.reviewReason && row.lookupFailures >= slowThreshold))
}

function resumeDelivery(row, now) {
  const next = Math.min((row.checkAttempts || 0) + 1, intervals.delivered.length - 1)
  return { ...schedule('delivered', now, next), lookupFailures: 0, reviewReason: '',
    needsDeliveryAck: false, ackLeaseUntil: 0 }
}

// Let visible pages refresh their account snapshot after the first few
// reconciliation windows. These are local deadlines, not extra XPay calls.
function rightsRefreshAt(grants, now) {
  let last = 0
  for (const grant of grants || []) {
    if (grant.source || !validOrderId(grant.orderId)) continue
    const start = grant.startsAt || grant.paidAt
    if (start > last && start <= now) last = start
  }
  if (!last) return 0
  for (const offset of [5, 12, 30, 90]) {
    const deadline = last + offset * minute
    if (deadline > now) return deadline
  }
  return 0
}

module.exports = { schedule, rightsRefreshAt, retryDelivery, slowThreshold, recoveringDelivery, resumeDelivery }

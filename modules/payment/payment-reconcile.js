'use strict'

// The host authorizes the timer before calling this worker. All lookups use
// the same payment verifier as a foreground order refresh. The optional task
// consumer only receives spare capacity after the due orders.
function createReconciliation({ store, policy, payment, scheduledTrades, booking, confirmCancellation }) {
  const { db, doc, read, names } = store
  const { schedule, retryDelivery, slowThreshold, recoveringDelivery } = policy

  // A short lease lets a later timer recover a crashed invocation. All changes
  // to a payment's state replace the lease with a fresh schedule in the same tx.
  async function checkOne(candidate, deadline) {
    const id = candidate._id
    const row = await db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', id)
      const current = await read(ref)
      const now = Date.now()
      if (!current || current.env !== 0 || !(current.nextCheckAt > 0) || current.nextCheckAt > now ||
          current.nextCheckAt !== candidate.nextCheckAt) return null
      const nextCheckAt = now + 120000
      await ref.update({ data: { nextCheckAt } })
      return { ...current, nextCheckAt }
    })
    if (!row) return 'skipped'
    let result
    try {
      result = await payment.syncKnownOrder(row, id, { checkUnpaid: true, fromTimer: true, deadline })
      result = await confirmCancellation(row.openid, id, result)
    } catch (_) { /* An unavailable payment provider is not evidence of a failed sale. */ }
    const outcome = await db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', id)
      const after = await read(ref)
      // flagReview has already scheduled and logged this transition. Count
      // it immediately instead of waiting until the last retry is exhausted.
      if (after && after.state === row.state && after.reviewReason &&
          after.reviewReason !== row.reviewReason) return 'opened'
      if (!after || after.nextCheckAt !== row.nextCheckAt || after.state !== row.state ||
          after.reviewReason !== row.reviewReason) return 'updated'
      if (booking.expirable(after, id, Date.now())) {
        await ref.update({ data: booking.localClose(after, Date.now()) })
        return 'updated'
      }
      if (result && result.deferred) {
        await ref.update({ data: { nextCheckAt: Date.now() + 60000, reconcileCursor: result.resumeAt || '' } })
        return 'retry'
      }
      const failed = !result || result.verified === false
      const open = after.protocol === 2 && after.openTradeIds?.length > 0 &&
        (after.state === 'pending' || Date.now() < after.createdAt + booking.observe)
      const final = (after.state === 'closed' || after.state === 'refunded') &&
        !after.reviewReason && !after.pendingRefund && !open && !after.needsDeliveryAck && !after.awaitingTradeIds?.length &&
        !(after.state === 'closed' && after.paymentVerifiedAt)
      if (final && !failed && (!after.watchUntil || after.watchUntil <= Date.now())) {
        await ref.update({ data: schedule('terminal', Date.now()) })
        return 'checked'
      }
      const kind = after.reviewReason || after.pendingRefund ? 'review' : after.needsDeliveryAck ? 'ack' :
        after.state === 'delivered' && !after.awaitingTradeIds?.length ? 'delivered' : 'pending'
      const attempts = (after.checkAttempts || 0) + 1
      const next = schedule(kind, Date.now(), attempts)
      if (final && !failed && after.watchUntil > Date.now()) {
        next.nextCheckAt = Math.min(next.nextCheckAt || after.watchUntil, after.watchUntil)
      }
      if (after.protocol === 2 && after.state === 'pending' && after.expiresAt > Date.now() &&
          !after.reviewReason && !after.paymentVerifiedAt && next.nextCheckAt) {
        next.nextCheckAt = Math.min(next.nextCheckAt, after.expiresAt)
      }
      if (failed && (kind === 'delivered' || recoveringDelivery(after))) {
        const retry = retryDelivery(after, Date.now())
        await ref.update({ data: retry })
        return retry.lookupFailures === slowThreshold ? 'slow' : 'retry'
      }
      // A missing receipt can arrive well after the initial reconciliation
      // windows. Keep retrying only inconclusive payments, refunds and acks.
      const paymentPending = after.state === 'pending' && (after.submittedAt || after.paymentVerifiedAt)
      const incomplete = after.needsDeliveryAck || after.awaitingTradeIds?.length || paymentPending
      const awaiting = after.pendingRefund || (after.protocol === 2 &&
        ((!after.reviewReason && incomplete) || after.reviewReason === 'DELIVERY_STALLED'))
      if (awaiting && !next.nextCheckAt) {
        const delays = [1, 3, 7]
        const index = Math.min(after.receiptRetries || 0, delays.length - 1)
        await ref.update({ data: { receiptRetries: index + 1, nextCheckAt: Date.now() + delays[index] * 86400000,
          reconcileCursor: '' } })
        return index === 0 ? 'slow' : 'retry'
      }
      const exhausted = !next.nextCheckAt && (failed || kind !== 'delivered') &&
        !(result && result.cancelled && !after.reviewReason)
      await ref.update({ data: {
        ...next, lookupFailures: 0, ...(after.reconcileCursor ? { reconcileCursor: '' } : {}),
        ...(after.receiptRetries ? { receiptRetries: 0 } : {}),
        ...(exhausted ? { reviewReason: after.reviewReason || 'RECONCILIATION_REQUIRED' } : {})
      } })
      return exhausted ? 'review' : 'checked'
    })
    if (outcome === 'review') console.warn('[会员订单待复核]', JSON.stringify({ tail: id.slice(-4) }))
    if (outcome === 'slow') console.warn('[会员对账降频]', JSON.stringify({ tail: id.slice(-4) }))
    return outcome
  }

  async function run(runExtra) {
    if (!payment.configured()) return { checked: 0, disabled: true }
    const cmd = db.command
    const { data } = await db.collection(names.orders)
      .where({ nextCheckAt: cmd.gt(0).and(cmd.lte(Date.now())) })
      .orderBy('nextCheckAt', 'asc').limit(12).get()
    // Limit concurrency and leave headroom for the 30s function timeout.
    const deadline = Date.now() + 10000
    const outcomes = []
    // Budget up to 12 primary trade lookups. Secondary verification and
    // refund receipts have their own limits. Unclaimed orders remain due.
    let remaining = 12
    for (let i = 0; i < data.length && remaining && Date.now() < deadline;) {
      const selection = []
      while (i < data.length && selection.length < 3) {
        const cost = data[i].protocol === 2 && booking.validTradeList(data[i]._id, data[i].tradeIds)
          ? Math.max(1, scheduledTrades(data[i]).length) : 1
        if (cost > remaining) { remaining = 0; break }
        remaining -= cost
        selection.push(data[i++])
      }
      const batch = await Promise.allSettled(selection.map(candidate => checkOne(candidate, deadline)))
      outcomes.push(...batch.map(item => item.status === 'fulfilled' ? item.value : 'failed'))
    }
    // The operator queue may use at most one remaining lookup, always after normal fulfilment.
    if (remaining && Date.now()<deadline && runExtra) {
      try { await runExtra(deadline,new Set(data.map(item=>item._id))) }
      catch (_) { console.warn('[核验任务] 延后重试') }
    }
    const summary = { checked: outcomes.filter(s => s !== 'skipped').length,
      review: outcomes.filter(s => s === 'review' || s === 'opened' || s === 'slow').length,
      failed: outcomes.filter(s => s === 'failed').length }
    if (summary.failed) console.warn('[会员对账失败]', JSON.stringify(summary))
    return summary
  }
  return run
}

module.exports = { createReconciliation }

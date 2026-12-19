'use strict'
const { matchesProduct, verifySettlement } = require('../modules/payment/verify-transaction')
const { decideDelivery } = require('../modules/payment/payment-delivery')
const { resolveRefund, datedReceipts } = require('../modules/payment/payment-refund')
const { membership } = require('../modules/membership/index')

module.exports = function createLedger({ store, attempts, checkout, afterRefund, benefits = membership }) {
  // All persistent transitions use a fresh order and its bound attempt. A signed
  // response to an earlier attempt is never applied to the active cashier by proxy.
  const { db, doc, read, key } = store
  if (!['grant', 'recalculate', 'activeDays'].every(method => typeof benefits[method] === 'function')) {
    throw Error('INVALID_GRANT_POLICY')
  }
  const { schedule, recoveringDelivery, resumeDelivery } = require('./reconcile-policy')
  const { attemptRef, matches, bump, clean, leaseEnd, unpaidProof, deadline } = attempts

  const observed = row => ({ ...(row.pendingRefund ? { refundPending: true } : {}), state: row.state === 'closed' && row.paymentVerifiedAt ? 'pending' : row.state,
    ...(row.reviewReason ? { reviewReason: row.reviewReason, verified: false } : {}) })
  const stillChecking = row => ({ ...observed(row), verified: false })
  const retryable = new Set(['PAYMENT_RECORD_MISSING', 'RECONCILIATION_REQUIRED', 'DELIVERY_STALLED'])

  async function transition(order, id, tradeId, handle) {
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', id)
      const row = await read(ref)
      const item = attemptRef(tx, order.appid, tradeId)
      const a = await read(item)
      if (!attempts.owns(row, order) || !matches(a, row, id, tradeId)) throw Error('PAYMENT_DETAILS_MISMATCH')
      const now = Date.now()
      const save = async (patch, evidence, datesOnly = false) => {
        if (evidence) await item.update({ data: evidence })
        if (!patch) return row
        const data = datesOnly ? { ...patch, updatedAt: now } : { ...bump(row, now), ...leaseEnd, ...patch }
        await ref.update({ data })
        return { ...row, ...data }
      }
      return handle({ tx, row, now, a, save })
    })
  }

  async function review(order, id, tradeId, reason, evidence = {}) {
    return transition(order, id, tradeId, async ({ row, a, now, save }) => {
      if (row.version !== order.version || a.refundSettled) return stillChecking(row)
      if (row.reviewReason === reason && row.reviewTradeId === tradeId &&
          Object.entries(evidence).every(([k,v]) => a[k] === v)) return stillChecking(row)
      if (row.reviewReason && !retryable.has(row.reviewReason) &&
          !['PARTIAL_REFUND', 'REFUND_AWAITING_CONFIRMATION', 'REFUND_FAILED'].includes(row.reviewReason)) return stillChecking(row)
      const patch = { ...evidence, reviewReason: reason, reviewTradeId: tradeId,
        reviewOpenedAt: now, hidden: false, safeToRetry: false, ...schedule('review', now) }
      console.warn('[会员订单复核]', JSON.stringify({ reason: patch.reviewReason, tail: id.slice(-4) }))
      return stillChecking(await save(patch, { ...evidence, safe: false, reviewReason: reason }))
    })
  }

  async function unpaid(order, id, tradeId, p, started) {
    return transition(order, id, tradeId, async ({ row, a, now, save }) => {
      if (row.version !== order.version || row.checkUntil > now) return stillChecking(row)
      if (a.refundSettled) return observed(row)
      const proof = unpaidProof(a, p, now, row, started)
      if (!proof || a.safe && !proof.safe) {
        if (row.reviewReason) return stillChecking(row)
        return stillChecking(await save({ reviewReason: 'UNPAID_CONFLICT', reviewOpenedAt: now, hidden: false,
          safeToRetry: false, ...schedule('review', now) }, { safe: false }))
      }
      if (row.state !== 'pending' || row.paidTradeId || row.paymentVerifiedAt) {
        if (!proof.safe || !row.openTradeIds.includes(tradeId)) return observed(row)
        return observed(await save({ openTradeIds: row.openTradeIds.filter(t => t !== tradeId) }, proof))
      }
      const open = proof.safe ? row.openTradeIds.filter(t => t !== tradeId) : row.openTradeIds
      const safeToRetry = !open.length && proof.safe
      if (!clean(row) && !attempts.manageable(row, id)) return stillChecking(row)
      const closing = attempts.expirable(row, id, started)
      const patch = { openTradeIds: open, safeToRetry, reviewReason: '' }
      if (closing) Object.assign(patch, attempts.localClose(row, now))
      else if (safeToRetry && !row.safeToRetry && !row.submittedAt) patch.nextCheckAt = deadline(row)
      else if (row.reviewReason) Object.assign(patch, schedule('pending', now))
      const changed = closing || patch.nextCheckAt !== undefined || row.safeToRetry !== safeToRetry ||
        open.length !== row.openTradeIds.length || Object.entries(proof).some(([k,v]) => a[k] !== v)
      const updated = changed ? await save(patch, proof) : row
      return { ...observed(updated), unpaid: updated.state === 'pending' && !updated.submittedAt,
        ...(closing ? { cancelled: true } : {}) }
    })
  }

  // The projection is bounded by the ten signed attempts. Old V2 orders have
  // one implicit receipt. Never infer an extra grant from an unverified attempt.
  function payments(row) {
    if (Array.isArray(row.payments)) return row.payments
    if (!row.paidTradeId || !row.platformId) return []
    const refunded = row.state === 'refunded'
    return [{ tradeId: row.paidTradeId, platformId: row.platformId,
      paidAt: row.paidAt || 0, startsAt: row.startsAt || 0,
      granted: row.state === 'delivered', refunded,
      refundAmount: refunded ? row.price : 0,
      pendingRefund: row.reviewReason === 'REFUND_AWAITING_CONFIRMATION',
      needsDeliveryAck: !!row.needsDeliveryAck, ackLeaseUntil: row.ackLeaseUntil || 0 }]
  }

  function receipt(row, tradeId) {
    return payments(row).find(item => item.tradeId === tradeId)
  }

  function summarize(row, list) {
    const granted = list.filter(item => item.granted)
    const outstanding = list.some(item => !item.granted && !item.refunded) ||
      row.awaitingTradeIds?.some(t => !list.some(entry => entry.tradeId === t))
    const pendingRefund = list.some(item => item.pendingRefund)
    const refundDates = list.flatMap(item => item.refundDates || []).map(({at, amount}) => ({at, amount}))
    const refundAmount = list.reduce((n,item)=>n+item.refundAmount,0)
    const refundTimesComplete = !pendingRefund && refundAmount>0 && refundDates.reduce((n,x)=>n+x.amount,0)===refundAmount
    const main = granted[0] || list.find(item => !item.refunded) || list[0]
    const activeDays = benefits.activeDays(row, granted.length)
    if (!Number.isSafeInteger(activeDays) || activeDays < 0) throw Error('INVALID_GRANT_POLICY')
    return {
      payments: list, paidCount: list.length, paidAmount: row.price * list.length,
      refundAmount, ...(refundAmount?{refundTimesComplete,refundDates}:{}),
      activeDays,
      partialRefund: list.some(item => item.refundAmount > 0 && item.refundAmount < row.price),
      pendingRefund, needsDeliveryAck: list.some(item => item.needsDeliveryAck),
      ackLeaseUntil: Math.max(...list.map(item => item.ackLeaseUntil || 0)),
      paidTradeId: main.tradeId, platformId: main.platformId,
      paidAt: main.paidAt, startsAt: main.startsAt,
      state: granted.length ? 'delivered' : outstanding ? 'pending' : 'refunded'
    }
  }

  async function updateReceipt(order, id, tradeId, change) {
    return transition(order, id, tradeId, async ({ row, a, now, save }) => {
      const entry = receipt(row, tradeId)
      if (!entry?.granted || entry.platformId !== a.platformId || !entry.needsDeliveryAck ||
          row.reviewReason || row.version !== order.version) return null
      const patch = change(entry, now)
      if (!patch) return null
      const list = payments(row).map(item => item.tradeId === tradeId ? { ...item,
        ackLeaseUntil: patch.ackLeaseUntil || 0, needsDeliveryAck: patch.needsDeliveryAck ?? item.needsDeliveryAck } : item)
      const summary = summarize(row, list)
      return save({ ...patch, ...summary, ...(summary.needsDeliveryAck && !patch.ackLeaseUntil ? schedule('ack', now) : {}) })
    })
  }

  // A merchant attempt, a platform payment and its channel transaction may each
  // be associated only once. All bindings and grants commit in one transaction.
  async function bindPayment(tx, row, id, tradeId, p) {
    const ids = [key(row.env, p.wx_order_id)]
    if (p.wxpay_order_id) ids.push(key('transaction', row.appid, row.env, p.wxpay_order_id))
    const missing = []
    for (const hash of ids) {
      const ref = doc(tx, 'transactions', hash)
      const bound = await read(ref)
      if (bound && (bound.orderId !== id || bound.tradeId !== tradeId)) throw Error('PAYMENT_ORDER_ALREADY_USED')
      if (!bound) missing.push(ref)
    }
    for (const ref of missing) await ref.set({ data: { orderId: id, tradeId } })
  }

  async function settle(order, id, tradeId, p, { refunds = [], delivery, pin, rechecked, recover } = {}) {
    return transition(order, id, tradeId, async ({ tx, row, a, now, save }) => {
      const prev = receipt(row, tradeId)
      const { reversal, paidAt } = verifySettlement(row, tradeId, a, p, prev, now)
      // Older records and early payment replies may only have a platform ID.
      // Bind the channel transaction as soon as it is known, even on a replay.
      const transactionId = p.wxpay_order_id || a.transactionId || ''
      const bind = () => bindPayment(tx, row, id, tradeId, { ...p, wxpay_order_id: transactionId })
      // Gate all first grants here, including delivery pushes and a partial
      // refund discovered before delivery. A platform ID alone cannot grant.
      if (!transactionId && !a.refundSettled && !prev?.granted && !prev?.refunded &&
          (!reversal || p.left_fee > 0)) {
        const waiting = row.awaitingTradeIds || []
        if (waiting.includes(tradeId)) return stillChecking(row)
        console.warn('[会员交易凭据待补齐]', JSON.stringify({ tail: id.slice(-4), type: p.order_type, status: p.status }))
        const verified = await save({ awaitingTradeIds: [...waiting, tradeId],
          state: row.state === 'delivered' ? 'delivered' : 'pending', hidden: false,
          ...(row.state === 'refunded' ? { payments: payments(row) } : {}),
          safeToRetry: false, submittedAt: row.submittedAt || now, ...schedule('pending', now)
        }, { seen: true, seenId: p.wx_order_id, safe: false, paidAt, paidFee: p.paid_fee,
          orderType: p.order_type, channelId: p.channel_order_id || a.channelId || '', awaitingSince: now })
        return stillChecking(verified)
      }
      const bindPrevious = !!(prev && transactionId && !a.transactionBound)
      if (bindPrevious) {
        await bind()
        await save(null, { transactionId, transactionBound: true })
      }
      // The old client can reconcile a later refund and reserialize the attempt
      // as id + amount only. The per-payment entries survive that update.
      const prior = reversal ? (a.refunds || []).map(r => {
        const known = prev?.refundDates?.find(d => d.id === r.id && d.amount === r.amount)
        return !r.refundedAt && known?.at ? { ...r, refundedAt: known.at } : r
      }) : []
      if (reversal && prev && !prev.pendingRefund && prev.refundAmount === row.price - p.left_fee &&
          refunds.length === 1 && refunds[0].refundedAt) {
        const dates = datedReceipts(prior, refunds[0], prev.paidAt, prev.refundAmount, now)
        if (!dates) return observed(row)
        const list = payments(row).map(item => item.tradeId === tradeId
          ? { ...item, refundDates: dates.refundDates } : item)
        const { refundDates, refundTimesComplete } = summarize(row, list)
        // Do not clear a reconciliation lease or invalidate an in-flight check.
        await save({ payments: list, refundDates, refundTimesComplete }, { refunds: dates.refunds }, true)
        return observed(row)
      }
      if (a.refundSettled || (prev?.refunded && !prev.pendingRefund)) return observed(row)
      if (recover) {
        if (row.version !== order.version || !recoveringDelivery(row) || p.status !== 4 || !prev?.granted ||
            a.platformId !== p.wx_order_id || !row.paymentVerifiedAt || prev.paidAt !== paidAt || a.paidAt !== paidAt ||
            a.paidFee !== row.price || p.order_fee !== row.price || p.left_fee !== row.price || a.orderType !== p.order_type ||
            (a.transactionId && a.transactionId !== p.wxpay_order_id) || (a.channelId && a.channelId !== p.channel_order_id) ||
            checkout.hasRefundEvidence(row) || checkout.hasRefundEvidence(a) || row.pendingRefund ||
            (a.reviewReason && !retryable.has(a.reviewReason))) return stillChecking(row)
        const bound = await read(doc(tx, 'transactions', key(row.env, p.wx_order_id)))
        if (bound?.orderId !== id || bound.tradeId !== tradeId) return stillChecking(row)
        const list = payments(row).map(x => x.tradeId === tradeId ? { ...x, needsDeliveryAck: false, ackLeaseUntil: 0 } : x)
        return observed(await save({ ...resumeDelivery(row, now), ...summarize(row, list) }))
      }
      if (!reversal && (prev?.refundAmount || prev?.pendingRefund || a.refundStatus != null)) return observed(row)
      if (!reversal && prev?.granted) {
        if (delivery && prev.needsDeliveryAck && !row.reviewReason) {
          const list = payments(row).map(x => x.tradeId === tradeId ? { ...x, needsDeliveryAck: false, ackLeaseUntil: 0 } : x)
          const summary = summarize(row, list)
          return observed(await save({ ...summary, ...schedule(summary.needsDeliveryAck ? 'ack' : 'delivered', now) }))
        }
        return observed(row)
      }
      if (rechecked && (row.version !== order.version || a.platformId !== p.wx_order_id)) return stillChecking(row)
      if (row.reviewReason && !retryable.has(row.reviewReason) &&
          !['MULTIPLE_PAYMENTS','REFUND_AWAITING_CONFIRMATION'].includes(row.reviewReason) &&
          !(reversal && ['PARTIAL_REFUND','REFUND_FAILED'].includes(row.reviewReason)) &&
          (!row.reviewTradeId || row.reviewTradeId === tradeId)) return stillChecking(row)
      const entry = { tradeId, orderType:p.order_type, platformId: p.wx_order_id, paidAt: a.paidAt || (Number.isSafeInteger(paidAt) ? paidAt : 0),
        startsAt: 0, granted: false, refunded: false, refundAmount: 0, pendingRefund: false,
        needsDeliveryAck: false, ackLeaseUntil: 0, ...prev }
      const evidence = { orderType: p.order_type, platformId: p.wx_order_id, paidAt: entry.paidAt,
        safe: false, seen: true, transactionId, transactionBound: !!transactionId,
        channelId: p.channel_order_id || a.channelId || '', paidFee: p.paid_fee }
      const list = payments(row).filter(x => x.tradeId !== tradeId)
      const base = { paymentVerifiedAt: row.paymentVerifiedAt || now, safeToRetry: false,
        ...(row.awaitingTradeIds ? { awaitingTradeIds: row.awaitingTradeIds.filter(t => t !== tradeId) } : {}),
        openTradeIds: row.openTradeIds.filter(t => t !== tradeId), hidden: false }
      if (pin) {
        if (prev) return { ...observed(row), pinned: row }
        await bind()
        const pinned = await save({ ...base, ...summarize(row, [...list, entry]), ...schedule('pending', now) }, evidence)
        return { ...observed(pinned), pinned }
      }
      if (reversal) {
        const refund = resolveRefund({ price: row.price, entry, prior, payment: p, refunds, now })
        if (refund.conflict) return stillChecking(row)
        if (refund.unchanged) return observed(row)
        Object.assign(entry, refund.entry)
        Object.assign(evidence, refund.evidence)
        if (entry.pendingRefund && prev?.pendingRefund && a.refundLeftFee === p.left_fee &&
            evidence.refunds.length === (a.refunds?.length || 0)) return observed(row)
      }
      const ref = doc(tx, 'rights', key(row.openid))
      const rights = await read(ref)
      const decision = decideDelivery({ rights, id, row, entry, now, delivery, reversal }, benefits)
      if (decision.conflict) {
        return stillChecking(await save({ ...base, reviewReason: 'PAYMENT_DELIVERY_CONFLICT', reviewTradeId: tradeId,
          reviewOpenedAt: now, ...schedule('review', now) }, evidence))
      }
      const { grants, changed } = decision
      Object.assign(entry, decision.entry)
      if (!bindPrevious) await bind()
      // Keep receipt order stable when the same payment is updated.
      const entries = prev ? payments(row).map(x => x.tradeId === tradeId ? entry : x) : [...list, entry]
      const summary = summarize(row, entries)
      const otherIssue = row.reviewTradeId && row.reviewTradeId !== tradeId && !retryable.has(row.reviewReason)
      const watching = (row.watchUntil > now && (row.watchTradeIds || row.tradeIds).some(t => !entries.some(e => e.tradeId === t)))
      const waiting = base.awaitingTradeIds?.length || entries.some(x => !x.granted && !x.refunded)
      const kind = otherIssue || summary.pendingRefund ? 'review' : summary.needsDeliveryAck ? 'ack' :
        waiting ? 'pending' : summary.state === 'delivered' ? 'delivered' :
        base.openTradeIds.length || watching ? 'pending' : 'terminal'
      await save({ ...base, ...summary, ...schedule(kind, now), lookupFailures: 0,
        ...(rechecked ? { deliveryRecheckedAt: now } : {}),
        ...(!otherIssue ? { reviewReason: '', reviewTradeId: '' } : {}) }, evidence)
      if (changed) {
        const aggregate = benefits.recalculate(grants, rights)
        if (!aggregate || typeof aggregate !== 'object' || Array.isArray(aggregate) || aggregate.then) {
          throw Error('INVALID_GRANT_POLICY')
        }
        const next = { ...aggregate, grants }
        await ref.set({ data: next })
        if (entry.refunded && afterRefund) await afterRefund(tx, row.openid, next, now)
      }
      return { state: summary.state, refundPending: summary.pendingRefund, refundConfirmed: reversal && !entry.pendingRefund }
    })
  }

  return { settle, review, unpaid, updateReceipt, observed, stillChecking, payments, receipt, matchesProduct }
}

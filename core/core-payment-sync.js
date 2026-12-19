'use strict'
const { deliveryEvidence } = require('../modules/payment/verify-transaction')

module.exports = function configureSync({ store, attempts, ledger }) {
  const { db, doc, read } = store
  const { recoveringDelivery } = require('./reconcile-policy')
  const nonempty = s => typeof s === 'string' && !!s.trim()

  // Use the same signed XPay transports and existing receipt grace period as
  // legacy orders. Neither the caller nor a push supplies settlement facts.
  function createSync(api) {
    async function lookup(config, row, tradeId, a, internal) {
      const p = await api.queryOrder(config, row, internal ? { wx_order_id: internal } : { order_id: tradeId })
      api.verifyPaymentOrder(p, tradeId, { ...row, platformId: a.platformId }, internal)
      if (p.env_type !== 1 || (a.orderType != null && a.orderType !== p.order_type)) throw Error('PAYMENT_DETAILS_MISMATCH')
      return p
    }

    async function receipt(config, row, id, tradeId, p) {
      const entry = ledger.receipt(row, tradeId)
      if (!entry?.needsDeliveryAck || !entry.granted || entry.platformId !== p.wx_order_id ||
          row.reviewReason || row.state !== 'delivered') return ledger.observed(row)
      if (p.status === 4) {
        await ledger.updateReceipt(row, id, tradeId, () => api.acknowledged())
        return ledger.observed(row)
      }
      if (Date.now() - entry.startsAt < api.ackGrace || entry.ackLeaseUntil > Date.now()) return ledger.observed(row)
      const claimed = await ledger.updateReceipt(row, id, tradeId, (_, now) => ({ ackLeaseUntil: now + 30000 }))
      if (claimed) {
        try {
          await api.ack(config, tradeId)
          await ledger.updateReceipt(claimed, id, tradeId, () => api.acknowledged())
        } catch (_) { /* The committed grant survives retryable receipt failures. */ }
      }
      return ledger.observed(row)
    }

    async function processTrade(config, row, id, a, p, delivery, started) {
      const tradeId = a.tradeId
      const { status, left_fee: left } = p
      const entry = ledger.receipt(row, tradeId)
      if (delivery && delivery.paymentInfo) {
        const { MchOrderNo, TransactionId } = delivery.paymentInfo
        if (TransactionId !== undefined && (!nonempty(TransactionId) ||
            (p.wxpay_order_id && TransactionId !== p.wxpay_order_id))) {
          return { state: 'invalid', reason: 'transaction' }
        }
        if (TransactionId && !p.wxpay_order_id) {
          if (!entry && [2, 3].includes(status)) return processTrade(config, row, id, a, p, null, started)
          return { state: 'invalid', reason: 'transaction' }
        }
        if (MchOrderNo !== undefined) {
          if (!nonempty(MchOrderNo)) return { state: 'invalid', reason: 'merchant_format' }
          if (MchOrderNo === p.wx_order_id) delivery.reference = 'internal'
          else if (MchOrderNo === p.channel_order_id) delivery.reference = 'channel'
          else if (TransactionId && (deliveryEvidence(row, tradeId, a, p, Date.now()) ||
              (entry?.granted && entry.platformId === p.wx_order_id))) {
            delivery.reference = 'transaction'
          } else return { state: 'invalid', reason: 'merchant_order' }
        }
      }
      if ([0, 1, 6].includes(status)) {
        if (delivery) return { state: 'invalid', reason: 'unpaid' }
        return ledger.unpaid(row, id, tradeId, p, started)
      }
      if (status === 5 || status === 8) {
        if (!Number.isSafeInteger(left) || left < 0 || left >= row.price) {
          return ledger.review(row, id, tradeId, 'REFUND_AMOUNT_MISMATCH')
        }
        if (a.refundSettled || (entry && !entry.pendingRefund && entry.refundAmount === row.price - left)) {
          return ledger.observed(row)
        }
        const refunds = await api.refundReceipts(config, row, p, a)
        return ledger.settle(row, id, tradeId, p, { refunds })
      }
      if (status === 7) return ledger.review(row, id, tradeId, 'REFUND_FAILED', { refundStatus: 7 })
      if (![2, 3, 4].includes(status)) return ledger.review(row, id, tradeId, 'UNKNOWN_PLATFORM_STATUS')
      if (a.refundSettled) return ledger.observed(row)
      if (p.refund_info || p.refund_fee || (status !== 4 && p.provide_time) ||
          (left !== undefined && left !== row.price) || (p.order_fee !== undefined && p.order_fee !== row.price)) {
        return ledger.review(row, id, tradeId, 'PAYMENT_CONFLICT')
      }
      if (!ledger.matchesProduct(p, row) || (a.transactionId && p.wxpay_order_id && a.transactionId !== p.wxpay_order_id) ||
          (a.channelId && p.channel_order_id && a.channelId !== p.channel_order_id)) {
        return ledger.review(row, id, tradeId, 'PAYMENT_CONFLICT')
      }
      if (entry?.granted) {
        // Validate a recovery against the original receipt in the ledger.
        // Ordinary healthy lookups stay on the existing read-only fast path.
        if (recoveringDelivery(row)) {
          if (status !== 4) return ledger.stillChecking(row)
          return ledger.settle(row, id, tradeId, p, { recover: true })
        }
        if (delivery || (p.wxpay_order_id && !a.transactionBound)) {
          const verified = await ledger.settle(row, id, tradeId, p, { delivery: !!delivery })
          if (delivery || verified.verified === false) return verified
        }
        return receipt(config, row, id, tradeId, p)
      }
      if (status === 4) {
        return ledger.review(row, id, tradeId, 'PLATFORM_DELIVERY_MISMATCH', { paymentVerifiedAt: Date.now() })
      }
      if (status === 3 && (!delivery || delivery.reference === 'transaction')) {
        const pinned = await ledger.settle(row, id, tradeId, p, { pin: true })
        if (!pinned.pinned) return pinned
        const current = pinned.pinned
        if (deliveryEvidence(current, tradeId, a, p, Date.now())) {
          const second = await lookup(config, current, tradeId, a, p.wx_order_id)
          if (second.order_type === p.order_type && deliveryEvidence(current, tradeId, a, second, Date.now()) &&
              ['channel_order_id','wxpay_order_id','paid_time','create_time','biz_meta'].every(k => p[k] === second[k])) {
            return ledger.settle(current, id, tradeId, second, { delivery: !!delivery, rechecked: true })
          }
        }
        if (Date.now() - p.paid_time * 1000 >= api.liveReviewGrace) return ledger.review(current, id, tradeId, 'DELIVERY_STALLED')
        return { state: 'pending', verified: false }
      }
      return ledger.settle(row, id, tradeId, p, { delivery: !!delivery })
    }

    async function probe(row, id, tradeId, attempt) {
      const config = api.configuration()
      const a = attempt || await read(attempts.attemptRef(db, row.appid, tradeId))
      if (!config || config.appId !== row.appid || config.env !== row.env || !attempts.matches(a, row, id, tradeId)) return null
      const p = await lookup(config, row, tradeId, a)
      if (!attempts.unpaidProof(a, p, Date.now(), row)) await processTrade(config, row, id, a, p)
      return p
    }

    async function single(row, id, tradeId, options, delivery) {
      const config = api.configuration()
      if (!config || config.appId !== row.appid || config.env !== row.env) return ledger.stillChecking(row)
      const a = await read(attempts.attemptRef(db, row.appid, tradeId))
      if (!attempts.matches(a, row, id, tradeId)) return ledger.stillChecking(row)
      const started = Date.now()
      let p
      try {
        p = await lookup(config, row, tradeId, a)
      } catch (error) {
        if (error.message === 'PAYMENT_DETAILS_MISMATCH') return ledger.review(row, id, tradeId, 'PAYMENT_CONFLICT')
        if (error.message !== 'XPAY_ORDER_NOT_FOUND' || delivery || a.seen || a.platformId || a.seenId ||
            a.paidAt || a.paidFee || a.transactionId || a.channelId) throw error
        // A signing that never reached the native API is still a real
        // attempt in our ledger, never proof of a credit or a platform close.
        return ledger.observed(row)
      }
      try {
        return await processTrade(config, row, id, a, p, delivery, started)
      } catch (error) {
        // A transaction bound elsewhere is a real conflict. Keep this order
        // non-payable instead of treating the conflict as a provider timeout.
        if (['PAYMENT_ORDER_ALREADY_USED', 'PAYMENT_DETAILS_MISMATCH'].includes(error.message)) {
          return ledger.review(row, id, tradeId, 'PAYMENT_CONFLICT')
        }
        throw error
      }
    }

    async function sync(row, id, options = {}, delivery) {
      if (!attempts.validTradeList(id, row.tradeIds) || (options.tradeId !== undefined && !row.tradeIds.includes(options.tradeId))) {
        return { state: 'unknown' }
      }
      const focus = options.tradeId || ledger.payments(row).find(p => p.pendingRefund)?.tradeId || row.awaitingTradeIds?.[0] ||
        row.paidTradeId || row.activeTradeId
      if (delivery) return single(row, id, focus, options, delivery)
      // Only the foreground target needs an immediate query. The scheduled
      // worker covers unresolved attempts and paid receipts, even if hidden.
      const pending = options.fromTimer ? scheduledTrades(row) : [focus]
      let result, failed = false
      const started = Date.now()
      for (const tradeId of pending) {
        if (options.deadline && Date.now() >= options.deadline) {
          return { state: row.state, verified: false, deferred: true, resumeAt: tradeId }
        }
        if (result || failed) row = await read(doc(db, 'orders', id))
        try {
          result = await single(row, id, tradeId, options)
        } catch (error) {
          if (!attempts.expirable(row, id, started) && pending.length === 1) throw error
          failed = true
        }
      }
      if (attempts.expirable(row, id, started)) {
        const latest = await db.runTransaction(async tx => {
          const ref = doc(tx, 'orders', id)
          const current = await read(ref)
          if (!attempts.owns(current, row) || !attempts.expirable(current, id, started)) return current
          const patch = attempts.localClose(current, Date.now())
          await ref.update({ data: patch })
          return { ...current, ...patch }
        })
        return ledger.observed(latest)
      }
      if (pending.length === 1 && !failed) return result
      const current = await read(doc(db, 'orders', id))
      return failed ? ledger.stillChecking(current) : ledger.observed(current)
    }
    return { sync, probe }
  }

  function scheduledTrades(row) {
    const entries = ledger.payments(row)
    const remaining = entries.filter(p => !p.refunded || p.pendingRefund)
    const active = remaining.map(entry => entry.tradeId)
    if (row.awaitingTradeIds) active.push(...row.awaitingTradeIds)
    if (row.state === 'pending' && !entries.length) active.push(row.activeTradeId)
    // Closed orders keep their historical attempts for a bounded late-pay window.
    if (row.state === 'closed' || row.watchUntil > Date.now()) {
      const watch = row.watchTradeIds || row.tradeIds
      active.push(...watch.filter(trade => !entries.some(entry => entry.tradeId === trade)))
    }
    if (row.state === 'pending' || Date.now() < row.createdAt + attempts.observe) {
      active.push(...(row.openTradeIds || []))
    }
    if (row.reviewTradeId) active.push(row.reviewTradeId)
    if (row.duplicateTradeIds) active.push(...row.duplicateTradeIds)
    const ids = [...new Set(active.filter(id => row.tradeIds.includes(id)))]
    const first = ids.indexOf(row.reconcileCursor)
    return first > 0 ? ids.slice(first) : ids
  }
  createSync.scheduledTrades = scheduledTrades
  return createSync
}

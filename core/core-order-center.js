'use strict'
const { paymentHistory } = require('./payment-history')
module.exports = function createCenter({ store, attempts, checkout, capabilities }) {
  const { db, doc, names, read } = store
  const { deadline, validId: isId, maxTrades, manageable, expirable, localClose } = attempts
  const { hasPaymentEvidence, hasRefundEvidence } = checkout

  const pageSize = 10
  const unavailable = { error: 'ORDER_UNAVAILABLE', message: '暂时无法操作这笔订单，请刷新后重试。' }

  function owned(row, { openid, appid }) {
    return !!(row && openid && appid && row.openid === openid && row.env === 0 && row.appid === appid)
  }

  function scope({ openid, appid, legacyOnly }, filter) {
    // Legacy clients validate IDs before displaying or paginating.
    // Do not let a new-format cursor or summary break an older device.
    const legacy = legacyOnly && !filter._id ? { _id: db.RegExp({ regexp: '^M[0-9a-f]{30}$', options: '' }) } : {}
    return { ...filter, ...legacy, openid, appid, env: 0 }
  }

  // A display status and permission to sign are deliberately independent.
  // A new signature always requires the checkout transaction's own recheck.
  function view(row, context) {
    const { now, capabilities: flags } = context
    const orderId = row._id
    const protocol = row.protocol === 2 ? 2 : 1
    // Show the deadline immediately even between two scheduler ticks.
    if (expirable(row, orderId, now)) {
      row = { ...row, ...localClose(row, now), version: row.version }
    } else if (row.reviewReason && manageable(row, orderId)) {
      row = { ...row, reviewReason: '' }
    }
    const { state, status, paidCount, paidAmount, refundAmount } = paymentHistory(row)
    const group = ['unpaid', 'verifying', 'closed', 'expired'].includes(status) ? 'unpaid' : 'paid'
    const expiresAt = protocol === 2 && Number.isSafeInteger(row.createdAt) && Number.isSafeInteger(row.expiresAt)
      ? deadline(row) : 0
    const busy = row.checkUntil > now || row.ackLeaseUntil > now || !!row.needsDeliveryAck || !!row.awaitingTradeIds?.length
    const uncertain = !!row.reviewReason || (hasRefundEvidence(row) && !row.partialRefund && status !== 'refunded') ||
      (group === 'unpaid' && hasPaymentEvidence(row))
    const writable = flags.orderCenterV2 && !row.hidden && !busy && !uncertain && isId(orderId) && owned(row, context)
    const canClose = writable && status === 'unpaid' && expiresAt > now && manageable(row, orderId)
    const purchasable = canClose && !context.permanent && (context.cards || []).some(card =>
      card.enabled === true && card.id === row.cardId && card.days === row.days &&
      card.price === row.price && card.productId && card.productId === row.productId)
    const checking = !!row.awaitingTradeIds?.length || status === 'verifying' || (status === 'unpaid' && !canClose) ||
      (uncertain && status !== 'refunding' && status !== 'paid')
    return {
      orderId, protocol, state, status, group, checking, paidCount,
      paidAmount,
      activeDays: row.activeDays ?? (status === 'success' ? row.days : 0),
      partialRefund: !!row.partialRefund, pendingRefund: !!row.pendingRefund,
      ...(row.pendingRefund ? { refundTradeId: row.payments?.find(p => p.pendingRefund)?.tradeId } : {}),
      tradeId: row.awaitingTradeIds?.[0] || row.activeTradeId || orderId, version: row.version || 0,
      cardId: row.cardId, days: row.days, productId: row.productId, price: row.price,
      createdAt: row.createdAt, paidAt: row.paidAt || 0, expiresAt, refundAmount,
      closeReason: row.closeReason || (state === 'closed' ? (row.cancelVerifiedAt ? 'cancelled' : 'closed') : ''),
      reviewReason: row.reviewReason || '', needsDeliveryAck: row.needsDeliveryAck === true,
      canResume: purchasable && flags.resumeOrders && row.tradeIds.length < maxTrades,
      canReplace: purchasable && flags.replaceOrders,
      canClose,
      canHide: writable && !(state === 'closed' && row.openTradeIds?.length) && ['closed', 'expired', 'success', 'refunded'].includes(status)
    }
  }

  function recent(filter) {
    return db.collection(names.orders).where(filter)
      .orderBy('createdAt', 'desc').orderBy('_id', 'desc').limit(pageSize + 1).get()
  }

  function priority(item) {
    if (item.reviewReason && item.reviewReason !== 'REFUND_AWAITING_CONFIRMATION') return 0
    if (item.status === 'refunding') return 3
    if (item.checking) return 0
    if (item.status === 'paid') return 1
    return item.status === 'unpaid' ? 2 : 4
  }

  async function summary(context) {
    if (!context.capabilities.orderCenterV2) return null
    const q = db.command
    const visible = scope(context, { hidden: q.neq(true) })
    const filter = q.and([visible, q.or([
      { reviewReason: q.gt('') }, { pendingRefund: true },
      { state: 'pending', cancelVerifiedAt: q.exists(false) },
      // A late payment can be pinned while the second signed lookup is
      // running, even after the local close or the legacy cancellation.
      { state: q.in(['pending', 'closed']), paymentVerifiedAt: q.gt(0) }
    ])])
    const { data } = await recent(filter)
    const items = data.filter(row => owned(row, context) && !row.hidden)
      .map(row => view(row, context))
      .filter(item => priority(item) < 4)
      .sort((a, b) => priority(a) - priority(b) || b.createdAt - a.createdAt)
    return items.length ? { ...items[0], pendingCount: Math.min(items.length, pageSize + 1) } : null
  }

  async function hiddenIds(context, ids) {
    if (!Array.isArray(ids)) return []
    const known = [...new Set(ids.slice(0, 30).filter(isId))]
    if (!known.length) return []
    const { data } = await db.collection(names.orders)
      .where(scope(context, { hidden: true, _id: db.command.in(known) })).limit(known.length).get()
    return data.filter(row => row.hidden && owned(row, context) && known.includes(row._id)).map(row => row._id)
  }

  async function history(context, { cursor, knownOrderIds }) {
    const q = db.command
    let filter = scope(context, { hidden: q.neq(true) })
    if (cursor != null && cursor !== '') {
      // The cursor can legitimately have been hidden on another device.
      const prev = isId(cursor) && await read(doc(db, 'orders', cursor))
      if (!owned(prev, context) || !Number.isSafeInteger(prev.createdAt)) {
        return { error: 'INVALID_CURSOR', message: '请重新打开订单记录' }
      }
      filter = q.and([filter, q.or([
        { createdAt: q.lt(prev.createdAt) },
        { createdAt: prev.createdAt, _id: q.lt(cursor) }
      ])])
    }
    const [{ data }, hiddenOrderIds] = await Promise.all([recent(filter), hiddenIds(context, knownOrderIds)])
    // The independent invalidation read may see a concurrent hide before
    // recent() does. Derive the cursor from the original query's page.
    const rows = data.filter(row => owned(row, context) && !row.hidden)
    return {
      orders: rows.slice(0, pageSize).filter(row => !hiddenOrderIds.includes(row._id)).map(row => view(row, context)),
      cursor: rows.length > pageSize ? rows[pageSize - 1]._id : null,
      serverNow: context.now, hiddenOrderIds
    }
  }

  async function hide(context, { orderId, version }) {
    if (!context.capabilities.hideOrders || !isId(orderId) || !Number.isSafeInteger(version)) return unavailable
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', orderId)
      const row = await read(ref)
      if (!owned(row, context)) return unavailable
      const result = { orderId, hidden: true, serverNow: context.now }
      if (row.hidden) return result
      const order = view({ ...row, _id: orderId }, context)
      if (!order.canHide || version !== order.version) {
        return { error: 'STALE_ORDER', message: '订单信息已更新，请刷新后再试。', order }
      }
      // Concurrent settlement or close wins the version check. A hidden
      // timed-out order must remain available to delayed payments.
      const close = expirable(row, orderId, context.now) ? localClose(row, context.now) : {}
      await ref.update({ data: { ...close, hidden: true, hiddenAt: context.now, version: version + 1 } })
      return result
    })
  }

  return { capabilities, view, summary, history, hide }
}

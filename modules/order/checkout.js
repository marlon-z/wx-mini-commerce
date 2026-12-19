'use strict'
const { validOrderId } = require('../../core/order-ids')
const { schedule } = require('../../core/reconcile-policy')

module.exports = function createCheckout({ store, catalog }) {
  const { db, doc, read, key, names, entitlement } = store
  const lockId = (openid, appid) => key('checkout', appid, 0, openid)
  const unresolved = row => row.reviewReason === 'MULTIPLE_PAYMENTS' ||
    (row.state === 'pending' && !row.cancelVerifiedAt) ||
    (row.protocol === 2 && !row.cancelVerifiedAt && ((row.openTradeIds && row.openTradeIds.length > 0) ||
      (row.state === 'closed' && row.paymentVerifiedAt)))
  const hasRefundEvidence = row => !!row.refundId || row.refundStatus != null ||
    row.refundLeftFee != null || row.refundReceiptStatus != null
  const hasPaymentEvidence = row => !!(row.platformId || row.paidAt || row.startsAt || row.needsDeliveryAck || row.ackLeaseUntil)

  async function ownsReservation(tx, row, id) {
    const lock = await read(doc(tx, 'transactions', lockId(row.openid, row.appid)))
    return !!lock && lock.kind === 'checkout' && lock.orderId === id
  }

  async function pending(openid, appid, source = db) {
    const lock = await read(doc(source, 'transactions', lockId(openid, appid)))
    if (!lock) return null
    const order = await read(doc(source, 'orders', lock.orderId))
    // A broken pointer must not allow the next payment to go through.
    if (!order || order.openid !== openid || order.appid !== appid || order.env !== 0) {
      throw new Error('INVALID_CHECKOUT_RECORD')
    }
    return unresolved(order) ? lock.orderId : null
  }

  // Only the transaction creating a new order receives a signature. Concurrent
  // devices contend on the same document, even if a different product was tapped.
  async function reserve(orderId, order) {
    const { openid, appid } = order
    return db.runTransaction(async tx => {
      const active = await pending(openid, appid, tx)
      if (active) return { pendingOrder: active }
      const ref = doc(tx, 'orders', orderId)
      const prior = await read(ref)
      if (prior) {
        if (prior.openid !== openid || prior.appid !== appid || prior.env !== order.env) throw new Error('ORDER_CONFLICT')
        return { pendingOrder: orderId }
      }
      // A retry trade also occupies its number for callers of the old protocol.
      if (await read(doc(tx, 'transactions', key('attempt', appid, order.env, orderId)))) throw Error('ORDER_CONFLICT')
      const rights = await read(doc(tx, 'rights', key(openid)))
      if (entitlement(rights).permanent) return { error: 'PERMANENT', message: '你已获得永久会员权益' }
      // An original unversioned SKU was validated before login. Check its first
      // migration here as well: the admin publisher writes the runtime pointer
      // and the SKU atomically. Versioned SKUs are always rechecked directly.
      const sku = order.productVersion
        ? await read(doc(tx, 'products', order.cardId))
        : (await read(doc(tx, 'configs', 'runtime')))?.products?.[order.cardId]
      const now = Date.now()
      if ((sku || order.productVersion) && !catalog.matches(sku, order, now)) {
        return { error: 'PAYMENT_UNAVAILABLE', message: '商品已更新，请刷新后重新确认' }
      }
      await ref.set({ data: { ...order, state: 'pending', createdAt: now, ...schedule('pending', now) } })
      await doc(tx, 'transactions', lockId(openid, appid)).set({ data: { kind: 'checkout', orderId } })
      return null
    })
  }

  // This is a local release of the purchase lock, not a platform close. Only
  // after two signed unpaid observations separated in time and an explicit
  // cancellation. Late payment pushes and scheduled checks can still deliver.
  async function confirmCancellation(openid, orderId, result) {
    if (result.state !== 'pending' || !result.unpaid || result.verified === false) return result
    const row = await read(doc(db, 'orders', orderId))
    if (!row || row.protocol === 2 || row.openid !== openid || !row.cancelRequestedAt || row.reviewReason ||
        hasPaymentEvidence(row) || hasRefundEvidence(row) ||
        Date.now() - row.cancelRequestedAt < 30000) return result
    if (row.cancelVerifiedAt && row.state === 'pending') return { state: 'closed', cancelled: true }
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', orderId)
      const current = await read(ref)
      if (!current || current.openid !== openid || current.state !== 'pending' || current.reviewReason ||
          hasPaymentEvidence(current) || hasRefundEvidence(current) ||
          current.cancelRequestedAt !== row.cancelRequestedAt) return { state: 'pending', verified: false }
      if (!current.cancelVerifiedAt) await ref.update({ data: { cancelVerifiedAt: Date.now() } })
      return { state: 'closed', cancelled: true }
    })
  }

  // Only an operator of the ADMINONLY order collection may record this
  // decision after independent merchant verification. No client action accepts
  // it. A later scheduled lookup must still return the exact missing-record
  // response. This never closes a platform order or changes any entitlement.
  async function releaseReviewedMissing(snapshot, id, queryStarted) {
    const decision = snapshot.missingReview
    const reference = value => typeof value === 'string' && /^[A-Za-z0-9._-]{3,80}$/.test(value)
    if (snapshot.env !== 0 || !validOrderId(id) || !decision ||
        !Number.isSafeInteger(queryStarted) || !Number.isSafeInteger(snapshot.createdAt) ||
        decision.action !== 'VERIFIED_UNPAID_NOT_PAYABLE' || decision.orderId !== id ||
        !reference(decision.operatorId) || !reference(decision.caseId) ||
        !Number.isSafeInteger(snapshot.reviewOpenedAt) || snapshot.reviewOpenedAt < snapshot.createdAt ||
        decision.reviewOpenedAt !== snapshot.reviewOpenedAt || !Number.isSafeInteger(decision.verifiedAt) ||
        decision.verifiedAt < snapshot.reviewOpenedAt || queryStarted - decision.verifiedAt < 30000 ||
        queryStarted - decision.verifiedAt > 86400000) return false
    const released = await db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', id)
      const row = await read(ref)
      if (!row || row.env !== 0 || row.openid !== snapshot.openid || row.appid !== snapshot.appid ||
          !unresolved(row) || row.reviewReason !== 'PAYMENT_RECORD_MISSING' ||
          row.reviewOpenedAt !== decision.reviewOpenedAt || row.nextCheckAt !== snapshot.nextCheckAt ||
          row.updatedAt !== snapshot.updatedAt || !row.missingReview ||
          Object.keys(decision).some(field => row.missingReview[field] !== decision[field]) ||
          row.platformOrderSeen || row.cancelRequestedAt || hasPaymentEvidence(row) || hasRefundEvidence(row)) return false
      if (!await ownsReservation(tx, row, id)) return false
      const rights = await read(doc(tx, 'rights', key(row.openid)))
      if (rights && (!Array.isArray(rights.grants) || rights.grants.some(grant => grant.orderId === id))) return false
      const now = Date.now()
      await ref.update({ data: {
        cancelRequestedAt: decision.verifiedAt, cancelVerifiedAt: now, missingRecheckedAt: queryStarted,
        reviewReason: '', updatedAt: now, ...schedule('pending', now),
        ...(row.protocol === 2 ? { version: row.version + 1, state: 'closed', closedAt: now,
          closeReason: 'not_created', openTradeIds: [], watchUntil: now + 86400000 } : {})
      } })
      return true
    })
    if (released) console.warn('[会员订单复核放行]', JSON.stringify({ tail: id.slice(-4), queryStarted }))
    return released
  }

  // Page by (creation time, id) rather than an offset, so a new order cannot
  // displace a row on subsequent pages. The cursor itself must belong to caller.
  async function history(openid, cursor) {
    const query = db.command
    const scope = { openid, env: 0, hidden: query.neq(true) }
    let filter = scope
    if (cursor != null && cursor !== '') {
      const prev = typeof cursor === 'string' && validOrderId(cursor) && await read(doc(db, 'orders', cursor))
      if (!prev || prev.env !== 0 || prev.openid !== openid) return { error: 'INVALID_CURSOR', message: '请重新打开订单记录' }
      filter = query.or([
        { ...scope, createdAt: query.lt(prev.createdAt) },
        { ...scope, createdAt: prev.createdAt, _id: query.lt(cursor) }
      ])
    }
    const { data } = await db.collection(names.orders).where(filter)
      .orderBy('createdAt', 'desc').orderBy('_id', 'desc').limit(11).get()
    const orders = data.slice(0, 10).map(row => ({
      orderId: row._id, cardId: row.cardId, price: row.price,
      state: row.cancelVerifiedAt && row.state === 'pending' ? 'closed' : row.state,
      createdAt: row.createdAt, paidAt: row.paidAt || 0,
      reviewReason: row.reviewReason || '', needsDeliveryAck: row.needsDeliveryAck === true
    }))
    return { orders, cursor: data.length > 10 ? orders[9].orderId : null }
  }

  return { lockId, pending, reserve, ownsReservation, confirmCancellation, hasPaymentEvidence, hasRefundEvidence, releaseReviewedMissing, history }
}

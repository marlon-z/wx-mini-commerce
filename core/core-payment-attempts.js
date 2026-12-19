'use strict'
module.exports = function createAttempts({ store, checkout, catalog, canPurchase }) {
  // Protocol 2 serializes only mutations of the same order or purchase intent.
  // Each signature has a permanent binding to its order, even after local close.
  const { randomBytes } = require('node:crypto')
  const { db, doc, key, read, entitlement } = store
  const { schedule } = require('./reconcile-policy')
  const { validOrderId: validId, validTradeId, validTradeList, maxTrades,
    isNumbered, newOrderId, numberedTrade } = require('./order-ids')
  const env = 0
  const lifetime = 15 * 60000
  const observe = 86400000
  const validIntent = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{12,64}$/.test(id)
  const stale = () => ({ error: 'STALE_ORDER', message: '订单信息已更新，请刷新后再试。' })
  const checking = () => ({ error: 'CHECKING', message: '正在核对微信付款结果，请勿重复支付。' })
  const unavailable = () => ({ error: 'PAYMENT_UNAVAILABLE', message: '当前暂不支持购买，已购权益可恢复。' })
  const deadline = row => Math.min(Number.isSafeInteger(row.expiresAt) ? row.expiresAt : Infinity, row.createdAt + lifetime)
  const bump = (row, now = Date.now()) => ({ version: row.version + 1, updatedAt: now })
  const leaseEnd = { checkId: '', checkUntil: 0 }
  const attemptRef = (source, appid, tradeId) => doc(source, 'transactions', key('attempt', appid, env, tradeId))
  const owns = (row, user) => row && row.env === env && row.openid === user.openid && row.appid === user.appid
  const matches = (a, row, id, tradeId) => a && a.kind === 'attempt' && owns(a, row) && a.orderId === id &&
    a.tradeId === tradeId && row.env === env && row.protocol === 2 && validTradeList(id, row.tradeIds) &&
    row.tradeIds.includes(tradeId) && a.price === row.price && a.productId === row.productId

  async function locate(user, tradeId) {
    if (!validTradeId(tradeId)) return null
    const a = await read(attemptRef(db, user.appid, tradeId))
    if (!a || !owns(a, user) || !validId(a.orderId)) return null
    const row = await read(doc(db, 'orders', a.orderId))
    return row && matches(a, row, a.orderId, tradeId) ? { row, a, id: a.orderId } : null
  }

  // 'safe' is evidence a single trade is no longer payable. A still-open
  // unpaid attempt can be superseded but stays in the reconciliation set.
  function unpaidProof(a, p, now, row, started = now) {
    const zero = v => v === undefined || v === 0
    if (![0, 1, 6].includes(p.status) || ![0, 7].includes(p.order_type) || p.env_type !== 1 ||
        p.order_id !== a.tradeId || a.paidAt || a.refundStatus != null || a.platformId ||
        !zero(p.paid_fee) || !zero(p.paid_time) || !zero(p.left_fee) || p.refund_info ||
        !zero(p.refund_fee) || !zero(p.provide_time) || (!zero(p.order_fee) && p.order_fee !== a.price) ||
        p.wxpay_order_id || (a.seenId && a.seenId !== p.wx_order_id)) return null
    if (p.biz_meta) {
      try {
        const { attach } = JSON.parse(p.biz_meta)
        if (attach !== undefined && attach !== row?.cardId) return null
      } catch (_) { return null }
    }
    if (p.status === 0) {
      if (a.seen || a.seenId || a.transactionId || a.channelId || a.paidFee || a.refundSettled ||
          p.paid_fee !== 0 || p.paid_time !== 0 || p.wx_order_id || p.channel_order_id || p.wxpay_order_id) return null
      // Store the first verified zero even if the client disappeared. Only an
      // independent query STARTED after the grace period can release this trade.
      const first = a.firstUnpaidAt || now
      const exited = a.exitAt > 0 && a.exitAt <= started
      const closing = row && row.activeTradeId === a.tradeId &&
        ((row.closeRequestedAt > 0 && row.closeRequestedAt <= started) || started >= deadline(row))
      const safe = Number.isSafeInteger(first) && first >= (a.createdAt || 0) && started - first >= 30000 &&
        (exited || !!closing)
      return { safe, firstUnpaidAt: first }
    }
    if ((p.paid_fee !== 0 || p.paid_time !== 0) &&
        (typeof p.wx_order_id !== 'string' || !p.wx_order_id.trim() || p.order_fee !== a.price)) return null
    return { safe: p.status === 6, seen: true, seenId: p.wx_order_id || '' }
  }

  function closed(row, reason, now) {
    return { ...bump(row, now), ...leaseEnd, state: 'closed', closedAt: now, closeReason: reason,
      reviewReason: '', safeToRetry: false, unpaidTradeId: '', openTradeIds: [],
      watchTradeIds: row.openTradeIds, watchUntil: now + observe, ...schedule('pending', now) }
  }

  function clean(row) {
    return row.state === 'pending' && !row.reviewReason && !row.hidden && !row.paymentVerifiedAt &&
      !row.paidTradeId && !row.paidCount && !row.paidAmount && !row.refundAmount && !row.pendingRefund &&
      !row.cancelVerifiedAt && !checkout.hasPaymentEvidence(row) && !checkout.hasRefundEvidence(row)
  }

  // A local close retires the business order and its UI, never the WeChat
  // transaction. Keep tradeIds and the original evidence for pushes and polling.
  function manageable(row, id) {
    if (!row || row.protocol !== 2 || row.submittedAt || !validId(id) ||
        !Number.isSafeInteger(row.version) || !Number.isSafeInteger(row.createdAt) ||
        !Number.isSafeInteger(row.expiresAt) || !validTradeList(id, row.tradeIds) ||
        row.activeTradeId !== row.tradeIds[row.tradeIds.length - 1] ||
        !Array.isArray(row.openTradeIds) || row.openTradeIds.some(t => !row.tradeIds.includes(t)) ||
        row.duplicateTradeIds?.length || row.cancelRequestedAt) return false
    // Older interrupted sessions may have been flagged solely for a missing
    // lookup. Never discard disputes, receipts or refund evidence.
    return clean(row) || (['PAYMENT_RECORD_MISSING', 'RECONCILIATION_REQUIRED'].includes(row.reviewReason) &&
      clean({ ...row, reviewReason: '' }))
  }

  function expirable(row, id, now) {
    return manageable(row, id) && !(row.checkUntil > now) && (deadline(row) <= now || !!row.closeRequestedAt)
  }

  function localClose(row, now) {
    return closed(row, row.closeRequestedAt ? 'cancelled' : 'expired', now)
  }

  function eligible(row, id, version, order, resume, now) {
    return owns(row, order) && row.version === version && manageable(row, id) &&
      !row.closeRequestedAt && deadline(row) > now &&
      (!resume || (row.tradeIds.length < maxTrades && row.cardId === order.cardId &&
        row.price === order.price && row.days === order.days && row.productId === order.productId))
  }

  function attemptRecord(order, id, tradeId, createdAt) {
    const { appid, openid, env, productId, price } = order
    return { kind: 'attempt', orderId: id, tradeId, createdAt, appid, openid, env, productId, price, safe: false }
  }

  const repeat = (old, intent) => old.kind === 'intent' && old.cardId === intent.cardId &&
    old.action === intent.action && old.sourceId === intent.sourceId && owns(old, intent)
    ? { pendingOrder: old.orderId, tradeId: old.tradeId } : stale()

  function unpaidAttempt(a) {
    return !a.paidAt && !a.paidFee && !a.platformId && !a.transactionId && !a.refundSettled &&
      !checkout.hasRefundEvidence(a) && (!a.reviewReason ||
        a.reviewReason === 'PAYMENT_RECORD_MISSING' || a.reviewReason === 'RECONCILIATION_REQUIRED')
  }

  // A missing query result is not a terminal receipt. It can only be treated
  // as unresolved if WeChat has never returned a record for this attempt.
  async function inspect(row, id, tradeId, probe) {
    const a = await read(attemptRef(db, row.appid, tradeId))
    if (!matches(a, row, id, tradeId) || !unpaidAttempt(a)) return null
    if (a.safe) return { tradeId, safe: true }
    const started = Date.now()
    try {
      const result = await probe(row, id, tradeId, a)
      const proof = result && unpaidProof(a, result, Date.now(), row, started)
      if (!proof) return null
      const changed = Object.entries(proof).some(([field, value]) => a[field] !== value)
      return { tradeId, safe: proof.safe, patch: changed ? proof : null }
    } catch (error) {
      if (error.message === 'XPAY_ORDER_NOT_FOUND' && !a.seen && !a.seenId && !a.channelId) {
        return { tradeId, safe: false }
      }
      return null
    }
  }

  // Limit concurrent platform lookups. None are made under a database
  // transaction. A payment push can supersede this lease at any point.
  async function inspectOpen(row, id, probe, until) {
    const unresolved = [...new Set([row.activeTradeId, ...row.openTradeIds])]
    const observations = []
    for (let i = 0; i < unresolved.length; i += 3) {
      if (Date.now() >= until) return null
      const batch = await Promise.all(unresolved.slice(i, i + 3).map(trade => inspect(row, id, trade, probe)))
      if (batch.some(item => !item)) return null
      observations.push(...batch)
    }
    return observations
  }

  async function allocate(tx, appid, legacyNumber, original, numbered, now) {
    // Legacy clients and legacy orders keep their original identifier format.
    for (let i = 0; i < 4; i++) {
      const id = original ? original._id : numbered ? newOrderId(now) : legacyNumber
      const tradeId = isNumbered(id) ? numberedTrade(id, original ? original.tradeIds.length + 1 : 1) : legacyNumber
      const tradeRef = attemptRef(tx, appid, tradeId)
      // A prior attempt reserves its ID even if it is no longer payable.
      if ((!original && await read(doc(tx, 'orders', id))) || await read(tradeRef) ||
          (original && !isNumbered(id) && await read(doc(tx, 'orders', tradeId)))) {
        if (original || !numbered) return null
        continue
      }
      return { orderId: id, tradeId, tradeRef }
    }
    return null
  }

  async function reserve(legacyNumber, order, event, flags, probe) {
    const { openid, appid } = order
    const { resumeOrderId, replaceOrderId, intentId, version } = event
    const resume = resumeOrderId !== undefined
    const replacing = replaceOrderId !== undefined
    const previous = resume ? resumeOrderId : replaceOrderId
    if (!flags.orderCenterV2 || (resume && !flags.resumeOrders) || (replacing && !flags.replaceOrders)) return unavailable()
    if (!validIntent(intentId) || (resume && replacing) || ((resume || replacing) &&
        (!validId(previous) || !Number.isSafeInteger(version)))) return stale()
    const intentKey = key('intent', appid, env, openid, intentId)
    const intent = { kind: 'intent', openid, appid, env, sourceId: previous || '',
      action: resume ? 'resume' : replacing ? 'replace' : 'create', cardId: order.cardId }
    const checkId = randomBytes(12).toString('hex')
    let findings
    if (resume) {
      const start = await db.runTransaction(async tx => {
        const dup = await read(doc(tx, 'transactions', intentKey))
        if (dup) return repeat(dup, intent)
        const ref = doc(tx, 'orders', previous)
        const current = await read(ref)
        const now = Date.now()
        if (!eligible(current, previous, version, order, true, now)) return stale()
        if (current.checkUntil > now) return checking()
        const until = now + 20000
        await ref.update({ data: { checkId, checkUntil: until } })
        return { current, until }
      })
      if (!start.current) return start
      try {
        findings = await inspectOpen(start.current, previous, probe, start.until)
      } catch (_) { findings = null }
    }
    return db.runTransaction(async tx => {
      const intentRef = doc(tx, 'transactions', intentKey)
      const dup = await read(intentRef)
      if (dup) return repeat(dup, intent)
      const priorRef = previous && doc(tx, 'orders', previous)
      const original = previous && await read(priorRef)
      const release = async failure => {
        if (resume && original?.checkId === checkId) await priorRef.update({ data: leaseEnd })
        return failure
      }
      if (previous && (!eligible(original, previous, version, order, resume, Date.now()) ||
          (resume ? original.checkId !== checkId || original.checkUntil <= Date.now() : original.checkUntil > Date.now()))) {
        return release(stale())
      }
      if (resume && !findings) return release(checking())
      if (replacing) {
        // A change of card closes only the old business order. Its own
        // callbacks and scheduled reconciliation keep running independently.
        const id = original.activeTradeId
        const current = await read(attemptRef(tx, appid, id))
        if (!matches(current, original, previous, id) || !unpaidAttempt(current)) return stale()
      }
      const rights = await read(doc(tx, 'rights', key(openid)))
      if (entitlement(rights).permanent) return release({ error: 'PERMANENT', message: '你已获得永久会员权益' })
      // A host can exclude a product the buyer already owns. Check fresh
      // rights before issuing a signature, never discard a later paid receipt.
      if (canPurchase && canPurchase({ row: order, rights }) !== true) {
        return release({ error: 'ALREADY_OWNED', message: '已拥有该商品，无需重复购买。' })
      }
      const product = await read(doc(tx, 'products', order.cardId))
      if (!catalog.matches(product, order)) {
        return release(unavailable())
      }
      const now = Date.now()
      const allocated = await allocate(tx, appid, legacyNumber, resume ? { ...original, _id: previous } : null,
        event.numberedTrades === true, now)
      if (!allocated || (previous && deadline(original) <= Date.now()) || (resume && original.checkUntil <= Date.now())) {
        return release(stale())
      }
      const { orderId, tradeId, tradeRef } = allocated
      const expiresAt = resume ? deadline(original) : now + lifetime
      const pending = resume ? findings.filter(item => !item.safe).map(item => item.tradeId) : []
      const fields = { activeTradeId: tradeId, openTradeIds: [...pending, tradeId], unpaidTradeId: '',
        safeToRetry: false, expiresAt, ...leaseEnd, ...schedule('pending', now) }
      if (resume) {
        for (const { tradeId: prior, patch } of findings) {
          if (patch) await attemptRef(tx, appid, prior).update({ data: patch })
        }
        await priorRef.update({ data: { ...fields, ...bump(original, now), reviewReason: '',
          tradeIds: [...original.tradeIds, tradeId] } })
      } else {
        if (replacing) await priorRef.update({ data: closed(original, 'replaced', now) })
        await doc(tx, 'orders', orderId).set({ data: { ...order, ...fields, state: 'pending', protocol: 2,
          version: 1, createdAt: now, updatedAt: now, hidden: false, tradeIds: [tradeId] } })
      }
      await tradeRef.set({ data: attemptRecord(order, orderId, tradeId, now) })
      await intentRef.set({ data: { ...intent, orderId, tradeId, createdAt: now } })
      return { orderId, tradeId, expiresAt, serverNow: now }
    })
  }

  async function signal(user, event, close = false) {
    const { orderId, tradeId, version, reason, intentId } = event
    if (!validId(orderId) || (close ? !validIntent(intentId) || !Number.isSafeInteger(version) :
      !validTradeId(tradeId) || !['cancelled', 'not_started'].includes(reason))) return stale()
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', orderId)
      const row = await read(ref)
      if (!owns(row, user) || row.protocol !== 2) return stale()
      const now = Date.now()
      if (close) {
        const closeKey = key('close', user.openid, orderId, intentId)
        if (row.closeKey === closeKey) return { ok: true, row: { ...row, _id: orderId } }
        if (!manageable(row, orderId) || row.version !== version || row.checkUntil > now ||
            (tradeId !== undefined && tradeId !== row.activeTradeId)) return stale()
        const a = await read(attemptRef(tx, user.appid, row.activeTradeId))
        if (!matches(a, row, orderId, row.activeTradeId) || !unpaidAttempt(a)) return stale()
        const data = { ...closed(row, deadline(row) <= now ? 'expired' : 'cancelled', now), closeKey }
        await ref.update({ data })
        return { ok: true, row: { ...row, ...data, _id: orderId } }
      } else {
        const refA = attemptRef(tx, user.appid, tradeId)
        const a = await read(refA)
        if (!matches(a, row, orderId, tradeId)) return stale()
        if (!a.exitAt && row.activeTradeId === tradeId && clean(row)) {
          await refA.update({ data: { exitAt: now, exitReason: reason } })
        }
      }
      return { ok: true }
    })
  }

  // The client can request verification only for its own active trade. A
  // success hint never proves a payment, grants access or resets on a replay.
  async function submitted(user, orderId, tradeId) {
    if (!validId(orderId) || !validTradeId(tradeId)) return stale()
    return db.runTransaction(async tx => {
      const ref = doc(tx, 'orders', orderId)
      const row = await read(ref)
      if (!owns(row, user) || row.protocol !== 2 || !row.tradeIds?.includes(tradeId)) return stale()
      if (row.activeTradeId !== tradeId || !manageable(row, orderId)) return { ok: true, row: { ...row, _id: orderId } }
      const a = await read(attemptRef(tx, user.appid, tradeId))
      if (!matches(a, row, orderId, tradeId)) return stale()
      const now = Date.now()
      const data = { ...leaseEnd, ...bump(row, now), submittedAt: now, submittedTradeId: tradeId,
        safeToRetry: false, reviewReason: '', ...schedule('pending', now) }
      await ref.update({ data })
      return { ok: true, row: { ...row, ...data, _id: orderId } }
    })
  }

  return { maxTrades, lifetime, attemptRef, matches, validId, validTradeId, validTradeList, locate, bump, clean, leaseEnd, unpaidProof, deadline,
    closed, manageable, expirable, localClose, submitted, reserve, signal, owns, checking, stale, unavailable, observe }
}

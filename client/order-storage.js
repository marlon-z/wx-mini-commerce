const { legacyId, validOrderId: isOrderId, isTradeId } = require('./identifiers')

function createOrderStorage({ orderKey, read, write, remove, describe = code => code }) {
  const validExit = reason => reason === 'cancelled' || reason === 'not_started'

  function pending(key = orderKey()) {
    if (!key) return []
    const value = read(key)
    if (isOrderId(value)) return [{ orderId: value }]
    if (!Array.isArray(value)) return []
    return value.filter(item => item && isTradeId(item.tradeId, item.orderId))
      .map(({ orderId, tradeId, exitReason, submitted }) => ({
        orderId, tradeId, ...(submitted === true ? { submitted: true } : validExit(exitReason) ? { exitReason } : {})
      }))
  }

  // A local success is a hint to verify one trade. It never grants access.
  // A callback from an older cashier must not mutate the newer attempt.
  function submitted(orderId, tradeId, value) {
    if (!isTradeId(tradeId, orderId)) return false
    try {
      const key = orderKey()
      const rows = pending(key)
      const row = rows.find(item => item.orderId === orderId && item.tradeId === tradeId)
      if (!row) return false
      if (typeof value !== 'boolean' || value === !!row.submitted) return !!row.submitted
      if (value) {
        delete row.exitReason
        row.submitted = true
      } else delete row.submitted
      write(key, rows)
      return value
    } catch (_) { return false }
  }

  // Piggyback a missed exit notice on the next lookup of this exact trade.
  // Never recreate a settled entry or transfer an exit to a newer signature.
  function exitNotice(orderId, tradeId, reason) {
    try {
      const key = orderKey()
      const rows = pending(key)
      const row = rows.find(item => item.orderId === orderId && item.tradeId === tradeId)
      if (!row || row.submitted || !isTradeId(tradeId, orderId)) return
      if (reason === undefined || reason === row.exitReason) return row.exitReason
      if (validExit(reason)) row.exitReason = reason
      else if (reason === null && row.exitReason) delete row.exitReason
      else return
      write(key, rows)
      return true
    } catch (_) { /* The cloud still verifies abandonment on close or expiry. */ }
  }

  function localOrder(key) {
    const first = pending(key)[0]
    return first && first.orderId
  }

  const limit = 30
  function preflight(key, oldId, independent = false) {
    if (!key) throw Error(describe('STORAGE_WRITE'))
    const items = pending(key)
    if (!independent && items.length >= limit && !items.some(item => item.orderId === oldId)) {
      throw Error(describe('STORAGE_FULL'))
    }
    // Check write access before asking the server to reserve a purchase.
    // Never overwrite the actual pending queue for a probe.
    const probe = key + '_probe'
    try {
      write(probe, 'ok')
      if (read(probe) !== 'ok') throw Error('write failed')
      remove(probe)
    } catch (_) { throw Error(describe('STORAGE_WRITE')) }
  }

  function remember(key, orderId, tradeId, replaced, independent = false) {
    if (!key || !isOrderId(orderId)) return false
    try {
      const old = pending(key)
      // Keep the original string contract with older cloud functions. Once a
      // queue exists never discard its other entries on a protocol rollback.
      if (legacyId(orderId) && !tradeId && !old.some(item => item.tradeId)) {
        if (localOrder(key) !== orderId) write(key, orderId)
        return localOrder(key) === orderId
      }
      const existing = old.find(item => item.orderId === orderId)
      tradeId = tradeId || (existing && existing.tradeId) || orderId
      if (!isTradeId(tradeId, orderId)) return false
      const others = old.filter(item => item.orderId !== orderId && item.orderId !== replaced)
      if (others.length >= limit) {
        if (!independent) return false
        // The cloud tracks every order. Keep the latest local references,
        // prioritizing confirmations that have not yet reached the server.
        others.sort((a, b) => Number(!!b.submitted) - Number(!!a.submitted))
        others.length = limit - 1
      }
      // The server keeps the entire history. We need only the latest attempt
      // per order to target the first lookup after a cold start.
      const head = existing && existing.tradeId === tradeId ? existing : { orderId, tradeId }
      const items = [head, ...others.map(item => ({ ...item, tradeId: item.tradeId || item.orderId }))]
      if (JSON.stringify(items) !== JSON.stringify(old)) write(key, items)
      return JSON.stringify(pending(key)) === JSON.stringify(items)
    } catch (_) { return false }
  }

  function clearSettled(id, key = orderKey(), tradeId) {
    if (!key || !isOrderId(id)) return
    try {
      const items = pending(key)
      const remaining = items.filter(item => item.orderId !== id ||
        (tradeId && item.tradeId && item.tradeId !== tradeId))
      if (items.length === remaining.length) return
      if (remaining.length) write(key, remaining)
      else remove(key)
    } catch (_) { /* Revalidate a stale reference on the next visit. */ }
  }

  return {
    isOrderId, isTradeId, orderKey, pending, localOrder, remember, clearSettled, preflight, exitNotice, submitted
  }
}

module.exports = { createOrderStorage }

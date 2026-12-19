'use strict'
const { membership } = require('../membership/index')

// Compute the change without touching the persisted grants. Historical
// grants with no tradeId belong to the original paid trade, never a retry.
// The caller persists this decision and the verified receipt atomically.
function decideDelivery({ rights, id, row, entry, now, delivery, reversal }, benefits = membership) {
  const grants = (rights?.grants || []).map(g => ({ ...g }))
  for (const g of grants) if (g.orderId === id && !g.tradeId) g.tradeId = row.paidTradeId
  const tradeId = entry.tradeId
  const at = grants.findIndex(g => g.orderId === id && g.tradeId === tradeId)
  if (entry.refunded) {
    if (at >= 0) grants.splice(at, 1)
    return { entry: { granted: false }, grants, changed: at >= 0 }
  }
  if (entry.pendingRefund || entry.granted) return { entry: {}, changed: false }
  if (at >= 0 || !entry.paidAt) return { conflict: true }
  const fields = benefits.grant({ row, rights })
  if (fields == null) return { conflict: true }
  if (typeof fields !== 'object' || Array.isArray(fields) || fields.then) throw Error('INVALID_GRANT_POLICY')
  const startsAt = Math.max(now, entry.paidAt)
  grants.push({ ...fields, orderId: id, tradeId, paidAt: entry.paidAt, startsAt })
  return { entry: { startsAt, granted: true, needsDeliveryAck: !delivery && !reversal }, grants, changed: true }
}

module.exports = { decideDelivery }

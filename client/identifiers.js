// Shared on both sides of the wire. Keep randomness and ID allocation on the server.
const maxTrades = 10
const legacyId = id => typeof id === 'string' && /^M[0-9a-f]{30}$/.test(id)
const isNumbered = id => typeof id === 'string' && /^M[0-9]{8}-[0-9]{6}-[A-Z0-9]{6}$/.test(id)
const validOrderId = id => legacyId(id) || isNumbered(id)

function validTradeId(id) {
  if (legacyId(id)) return true
  if (typeof id !== 'string' || id.length !== 26 || !isNumbered(id.slice(0, 23)) ||
      !/^-[0-9]{2}$/.test(id.slice(23))) return false
  const serial = Number(id.slice(-2))
  return serial >= 1 && serial <= maxTrades
}

// Legacy attempts have independent IDs. Only the server's attempt index
// can establish their ownership. Numbered attempts must share the order ID.
function isTradeId(id, orderId) {
  if (legacyId(orderId)) return legacyId(id)
  return isNumbered(orderId) && validTradeId(id) && id.startsWith(orderId)
}

module.exports = { maxTrades, legacyId, isNumbered, validOrderId, validTradeId, isTradeId }

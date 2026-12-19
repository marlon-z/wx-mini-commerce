const { randomBytes } = require('node:crypto')

const { maxTrades, legacyId: legacy, isNumbered, validOrderId, validTradeId } = require('../client/identifiers')

// 32 unambiguous symbols, five independent bits per character. Allocation
// inside the transaction also checks the order and payment IDs for collisions.
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
function newOrderId(now) {
  const stamp = new Date(now + 8 * 3600000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  const code = Array.from(randomBytes(6), byte => alphabet[byte & 31]).join('')
  return 'M' + stamp + '-' + code
}

const numberedTrade = (orderId, serial) => orderId + '-' + String(serial).padStart(2, '0')

function validTradeList(orderId, trades) {
  if (!Array.isArray(trades) || !trades.length || trades.length > maxTrades ||
      new Set(trades).size !== trades.length) return false
  if (legacy(orderId)) return trades[0] === orderId && trades.every(legacy)
  return isNumbered(orderId) && trades.every((id, index) => id === numberedTrade(orderId, index + 1))
}

module.exports = { validOrderId, validTradeId, validTradeList, isNumbered, newOrderId, numberedTrade, maxTrades }

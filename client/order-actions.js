const { validOrderId: isOrderId, isTradeId } = require('./identifiers')
const { isSettled } = require('./order-state')

// Page visibility, confirmation prompts and cursor rendering belong to the host.
// Each action receives a fresh view with permissions already reduced for this device.
function createOrderActions({ call, storage, checkout, describe = code => code, now = () => Date.now() }) {
  const stale = () => Error(describe('ORDER_STALE'))

  function history(cursor, known = []) {
    if (cursor && !isOrderId(cursor)) throw stale()
    return call('orderHistory', {
      orderProtocol: 2, numberedTrades: true, ...(cursor ? { cursor } : {}),
      ...(!cursor && known.length ? { knownOrderIds: known.slice(0, 30) } : {})
    })
  }

  // Only read the queue once per window, even for long order lists.
  function recover(orders) {
    let refs
    try { refs = storage.pending() } catch (_) { return }
    for (const item of refs) {
      const row = orders.get(item.orderId)
      if (!row || (item.tradeId && item.tradeId !== row.tradeId)) continue
      if (isSettled(row)) storage.clearSettled(item.orderId, undefined, item.tradeId)
      else if (item.submitted) orders.set(item.orderId, checkout.withSubmission(row, [item]))
    }
  }

  function change(row, fresh, hide) {
    if (!fresh || !isOrderId(row.orderId) || fresh.orderId !== row.orderId ||
        !(hide ? fresh.canHide : fresh.canClose) || !Number.isSafeInteger(row.version) ||
        fresh.version !== row.version || fresh.tradeId !== row.tradeId) throw stale()
    const data = { orderId: row.orderId, version: row.version, orderProtocol: 2 }
    if (hide) return call('hideOrder', data)
    if (row.tradeId) {
      if (!isTradeId(row.tradeId, row.orderId)) throw stale()
      data.tradeId = row.tradeId
    }
    data.intentId = 'close_' + now().toString(36) + '_' + Math.random().toString(36).slice(2)
    return call('closeOrder', data)
  }

  function sync(row) {
    // The refund can refer to an earlier attempt of this business order.
    const orderId = row.orderId
    const tradeId = isTradeId(row.refundTradeId, orderId) ? row.refundTradeId : undefined
    return checkout.syncOrder(row.pendingRefund ? { orderId, tradeId } : row)
  }

  return { history, recover, change, sync }
}

module.exports = { createOrderActions }

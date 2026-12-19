'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createCheckout, createOrderStorage, createOrderActions, orderState, checkoutDeadline } = require('../client')
const identifiers = require('../core/order-ids')

const now = Date.UTC(2026, 3, 1)
const orderId = 'M20260401-080000-QA3ZZ9'
const tradeId = orderId + '-01'
const row = {
  orderId, tradeId, protocol: 2, version: 1, state: 'pending', status: 'unpaid',
  createdAt: now, expiresAt: now + 900000, canResume: true, canClose: true
}
const status = {
  serverNow: now, paymentEnv: 0, iosPurchases: true,
  capabilities: { orderCenterV2: true, independentOrders: true, resumeOrders: true, replaceOrders: true }
}

function fixture(product = { id: 'a', productId: 'sku-a', price: 891, days: 2, enabled: true }) {
  const cache = new Map()
  const storage = createOrderStorage({
    orderKey: () => 'test', read: key => cache.get(key),
    write(key, value) {
      if (f.noSpace) throw Error('full')
      cache.set(key, value)
    },
    remove: key => cache.delete(key)
  })
  const calls = []
  const charges = []
  const f = {
    storage, cache, calls, charges, product,
    active: true, result: { state: 'pending', order: row },
    tradeId, open: request => request.success(),
    async call(action, data) {
      calls.push({ action, data })
      if (action === 'status') return { ...status, cards: [product] }
      if (action === 'createOrder' && f.createOffline) throw Error('offline')
      if (action === 'createOrder') return {
        orderId, tradeId: f.tradeId, outTradeNo: f.tradeId, paymentEnv: 0, serverNow: now, expiresAt: row.expiresAt,
        signature: 'signature', paySig: 'sig', mode: 'short_series_goods',
        signData: JSON.stringify({ env: 0, offerId: 'offer', currencyType: 'CNY', outTradeNo: f.tradeId,
          productId: product.productId, goodsPrice: product.price, attach: product.id, buyQuantity: 1, ...f.quote }, null, 2)
      }
      if (action === 'checkoutExited' && f.offline) throw Error('offline')
      return f.result
    }
  }
  const cashier = {
    login: async () => ({ code: 'one-use' }), supported: () => true,
    open: request => { charges.push(request); f.open(request) }
  }
  const ui = {
    visible: () => f.active, epoch: () => 0,
    confirm: () => 'confirm', isCurrent: () => true,
    getIntent: () => f.intent, setIntent: (_, intent) => { f.intent = intent },
    waiting: (_, stop) => { f.stop = stop }, endWaiting: () => { f.stop = null }
  }
  const checkout = createCheckout({
    storage, cashier, call: f.call, ui, now: () => now,
    device: () => f.device || { platform: 'android' },
    describe: code => f.noTranslation ? '' : code
  })
  const orders = createOrderActions({ storage, checkout, call: f.call })
  return Object.assign(f, { checkout, orders })
}

test('legacy and numbered IDs match server syntax, including the last permissible attempt', () => {
  const { storage } = fixture()
  const shared = require('../client/identifiers')
  assert.equal(shared.validOrderId, storage.isOrderId)
  assert.equal(shared.validOrderId, identifiers.validOrderId)
  assert.equal(shared.validTradeId, identifiers.validTradeId)
  assert.equal(shared.maxTrades, 10)
  for (const id of [orderId, 'M' + 'a'.repeat(30), tradeId, 'M', null]) {
    assert.equal(storage.isOrderId(id), identifiers.validOrderId(id))
  }
  for (let i = 0; i <= identifiers.maxTrades + 1; ++i) {
    const id = identifiers.numberedTrade(orderId, i)
    assert.equal(storage.isTradeId(id, orderId), i >= 1 && i <= 10)
    assert.equal(storage.isTradeId(id, orderId), identifiers.validTradeId(id))
  }
  assert.equal(storage.isTradeId(tradeId, orderId.replace('QA', 'QB')), false)
  for (const id of [orderId, orderId + '-9', orderId + '- 2', orderId + '-+1', orderId + '-1e0']) {
    assert.equal(identifiers.validTradeId(id), false)
    assert.equal(storage.isTradeId(id, orderId), false)
  }
  const legacy = 'M' + 'e'.repeat(30)
  assert.equal(storage.isTradeId('M' + 'a'.repeat(30), legacy), true)
  assert.equal(storage.isTradeId(tradeId, legacy), false)
  assert.equal(storage.isTradeId(legacy, orderId), false)
})

test('state and deadlines fail closed for expired and legacy orders, refund takes precedence', () => {
  assert.equal(orderState(row, now).canResume, true)
  assert.equal(orderState(row, now + 900000).canResume, false)
  assert.equal(orderState({ ...row, expiresAt: 0 }, now).canClose, false)
  assert.equal(orderState({ ...row, pendingRefund: true }, now).status, 'refunding')
  assert.equal(orderState({ ...row, reviewReason: 'UNKNOWN' }, now).canResume, false)
  assert.equal(checkoutDeadline.countdown(row, now), '15:00')
})

test('products and in-flight requests are isolated across two hosts using the same reference', async () => {
  const a = fixture()
  const b = fixture({ id: 'b', productId: 'sku-b', price: 923, days: 7, enabled: true })
  const session = {}
  await Promise.all([a, b].map(async f => {
    const result = await f.checkout.startCheckout(session, f.product, status)
    assert.equal(result.submitted, true)
    assert.deepEqual(f.storage.pending(), [{ orderId, tradeId, submitted: true }])
    assert.equal(f.charges.length, 1)
    assert.equal(JSON.parse(f.charges[0].signData).productId, f.product.productId)
    assert.equal(f.calls[0].data.expectedPrice, f.product.price)
    await Promise.all([f.checkout.syncOrder(row), f.checkout.syncOrder(row)])
    assert.equal(f.calls.length, 2)
    assert.equal(f.calls[1].data.submitted, true)
  }))
  a.storage.clearSettled(orderId)
  assert.equal(a.storage.pending().length, 0)
  assert.equal(b.storage.pending().length, 1)
})

test('bad signed price or reused trade on resume never opens the cashier', async () => {
  const f = fixture()
  f.quote = { goodsPrice: f.product.price + 1 }
  const result = await f.checkout.startCheckout({}, f.product, status)
  assert.equal(result.notStarted, true)
  assert.equal(f.calls[1].data.reason, 'not_started')
  f.quote = {}
  const item = { ...row, ...f.product, cardId: f.product.id }
  const resumed = await f.checkout.startCheckout({}, f.product, status, 'resume', item)
  assert.equal(resumed.notStarted, true)
  assert.equal(f.charges.length, 0)
  f.tradeId = orderId + '-02'
  const retried = await f.checkout.startCheckout({}, f.product, status, 'resume', item)
  assert.equal(retried.tradeId, f.tradeId)
  assert.equal(retried.submitted, true)
  assert.equal(f.charges.length, 1)
})

test('interruption, late success and callback replay stay tied to the signed attempt', async () => {
  const f = fixture()
  f.open = () => f.stop()
  const result = await f.checkout.startCheckout({}, f.product, status)
  assert.equal(result.interrupted, true)
  assert.equal(f.calls.length, 1)
  f.storage.remember('test', orderId, orderId + '-02')
  f.charges[0].success()
  f.charges[0].success()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].data.tradeId, tradeId)
  assert.equal(f.calls[1].data.submitted, true)
  assert.deepEqual(f.storage.pending(), [{ orderId, tradeId: orderId + '-02' }])
})

test('a failed cancellation notice is retried only on the next query of the same attempt', async () => {
  const f = fixture()
  f.offline = true
  f.open = request => request.fail({ errCode: -2 })
  const result = await f.checkout.startCheckout({}, f.product, status)
  assert.equal(result.cancelled, true)
  assert.equal(f.storage.pending()[0].exitReason, 'cancelled')
  await f.checkout.syncOrder({ orderId, tradeId: orderId + '-02' })
  assert.equal(f.calls[2].data.exitReason, undefined)
  await f.checkout.syncOrder(row)
  assert.equal(f.calls[3].data.exitReason, 'cancelled')
  assert.equal(f.storage.pending()[0].exitReason, undefined)
})

test('history, close, hide and refund lookup use the order protocol and recheck version', async () => {
  const f = fixture()
  await f.orders.history(null, [orderId])
  assert.deepEqual(f.calls[0], { action: 'orderHistory',
    data: { orderProtocol: 2, numberedTrades: true, knownOrderIds: [orderId] } })
  assert.throws(() => f.orders.change(row, { ...row, version: 2 }, false))
  assert.throws(() => f.orders.change(row, { ...row, orderId: orderId.replace('QA', 'QB') }, false))
  f.orders.change(row, row, false)
  assert.equal(f.calls[1].action, 'closeOrder')
  assert.equal(f.calls[1].data.tradeId, tradeId)
  const closed = { ...row, status: 'closed', canHide: true }
  f.orders.change(closed, closed, true)
  assert.equal(f.calls[2].action, 'hideOrder')
  await f.orders.sync({ ...row, pendingRefund: true, tradeId: orderId + '-02', refundTradeId: tradeId })
  assert.equal(f.calls[3].data.tradeId, tradeId)
})

test('missing translations cannot bypass platform, price or storage checks', async () => {
  const f = fixture()
  f.noTranslation = true
  f.device = { platform: 'ios', system: 'iOS 14.9', version: '8.0.68' }
  await assert.rejects(f.checkout.startCheckout({}, f.product, status), /UPGRADE_IOS/)
  f.device.system = 'iOS 16.3'
  f.device.version = '8.0.67'
  await assert.rejects(f.checkout.startCheckout({}, f.product, status), /UPGRADE_IOS_APP/)
  f.device.version = '8.0.68'
  f.noSpace = true
  await assert.rejects(f.checkout.startCheckout({}, f.product, status), /STORAGE_WRITE/)
  assert.equal(f.calls.length, 0)
  f.noSpace = false
  f.quote = { productId: 'sku-other' }
  const result = await f.checkout.startCheckout({}, f.product, status)
  assert.equal(result.quoteIssue, 'QUOTE_INVALID')
  assert.equal(f.charges.length, 0)
})

test('duplicate taps share a guard and retry after a lost create response keeps the request ID', async () => {
  const f = fixture()
  f.createOffline = true
  const session = {}
  const first = f.checkout.startCheckout(session, f.product, status)
  await Promise.all([
    assert.rejects(first, /offline/),
    assert.rejects(f.checkout.startCheckout(session, f.product, status), /ORDER_BUSY/)
  ])
  f.createOffline = false
  await f.checkout.startCheckout(session, f.product, status)
  assert.ok(f.calls[0].data.intentId)
  assert.equal(f.calls[0].data.intentId, f.calls[1].data.intentId)
  assert.equal(f.charges.length, 1)
  assert.equal(f.intent, null)
})

test('recovery replays a local success hint for exactly one attempt and removes only confirmed references', () => {
  const f = fixture()
  f.storage.remember('test', orderId, tradeId)
  f.storage.submitted(orderId, tradeId, true)
  const orders = new Map([[orderId, row]])
  f.orders.recover(orders)
  assert.equal(orders.get(orderId).status, 'verifying')
  assert.equal(orders.get(orderId).canResume, false)
  orders.set(orderId, { ...row, status: 'success', tradeId: orderId + '-02' })
  f.orders.recover(orders)
  assert.equal(f.storage.pending().length, 1)
  orders.set(orderId, { ...row, status: 'success' })
  f.orders.recover(orders)
  assert.equal(f.storage.pending().length, 0)
  assert.equal(f.calls.length, 0)
})

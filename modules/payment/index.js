'use strict'
// Service composition only. Authentication and the platform transport are
// supplied by the host. The SDK has no global configuration or client router.
const { randomBytes } = require('node:crypto')
const { verifyPaymentOrder } = require('./verify-transaction')
const { createRefundCommands } = require('./refund-commands')
const { createRefundVerifier } = require('./verified-refunds')
const { createLegacyLedger } = require('./legacy-ledger')
const { createLegacySync } = require('./legacy-payment')
const { schedule } = require('../../core/reconcile-policy')
const createSync = require('../../core/core-payment-sync')
const createLedger = require('../../core/core-payment-ledger')
const { createReconciliation } = require('./payment-reconcile')

function createPayment({ store, checkout, attempts, ledger, center, catalog, channel, configuration,
  afterRefund, canSell, iosEnabled, appIdentity = () => configuration()?.appId, allowLegacyCheckout = false, messages = {} }) {
  const { db, doc, read, key, recalculate } = store
  const { cards, product } = catalog
  const ackGrace = 15000
  const liveReviewGrace = 120000
  const { queryOrder, acknowledge: ack, checkoutSession, signCheckout } = channel
  const legacy = createLegacyLedger({
    store, checkout, schedule, acknowledged, afterRefund,
    canRecover: order => order.appid === configuration()?.appId &&
      cards.some(c => c.id === order.cardId && c.price === order.price && c.days === order.days)
  })
  const { applyOrder } = legacy
  const { refundReceipts, confirmedFullRefund, syncRefundEvent, confirmRefund } = createRefundVerifier({
    configuration, queryOrder, receiptOrder, ledger, legacy
  })
  const syncLegacy = createLegacySync({
    store, ledger: legacy, checkout, schedule, ownedOrder, configuration, queryOrder,
    ack, acknowledged, ackGrace, liveReviewGrace, confirmedFullRefund
  })
  const syncV2 = createSync({store,attempts,ledger})({
    queryOrder, verifyPaymentOrder, refundReceipts, configuration, acknowledged,
    ackGrace, liveReviewGrace, ack
  })

  function paymentEnv(appid) {
    const config = configuration()
    if (!canSell()) return null
    return config && config.appId === appid ? config.env : null
  }

  function products(appid, openid, platform) {
    return catalog.products(appid, openid, platform, paymentEnv(appid) !== null)
  }

  async function createOrder(openid, appid, cardId, code, expectedEnv, intentId, options = {}) {
    const config = configuration()
    if (!config || appid !== config.appId || typeof code !== 'string' || !code || code.length > 256 ||
        (expectedEnv !== undefined && config.env !== expectedEnv)) {
      return { error: 'PAYMENT_UNAVAILABLE', message: '购买暂未开放' }
    }
    const modern = options.orderProtocol === 2
    if (!modern && !allowLegacyCheckout) return attempts.stale()
    if (!modern && (options.resumeOrderId !== undefined || options.replaceOrderId !== undefined)) return attempts.stale()
    // Only early clients omitted the platform. Keep their standard channel
    // while applying the declared channel consistently to every new signature.
    const platform = !modern && options.platform === undefined ? 'android' : options.platform
    if ((modern && (!center.capabilities().orderCenterV2 || expectedEnv !== config.env)) ||
        !['android', 'ios', 'devtools', 'ohos', 'harmonyos', 'windows', 'mac'].includes(platform) ||
        (platform === 'ios' && !iosEnabled())) return attempts.unavailable()
    // Re-read the selected product at checkout, independent of the displayed list.
    const selected = cards.find(item => item.id === cardId)
    if (!selected || paymentEnv(appid) === null) return { error: 'PAYMENT_UNAVAILABLE', message: messages.unavailable || '此商品暂未开放购买' }
    if (intentId != null && (typeof intentId !== 'string' || !/^[a-zA-Z0-9_-]{12,64}$/.test(intentId))) {
      return { error: 'INVALID_INTENT', message: messages.reselect || '请重新选择商品' }
    }
    const card = product(selected, await read(doc(db, 'products', selected.id)) || {}, true, catalog.policy(openid), platform)
    const mismatch = catalog.verifyQuote(card, modern ? options : { platform })
    if (mismatch) return mismatch
    const user = await checkoutSession(config, code)
    if (user.openid !== openid || !user.session_key) {
      return { error: 'LOGIN_REQUIRED', message: '登录已失效，请重试' }
    }

    const legacyNumber = 'M' + (intentId ? key('purchase', appid, config.env, openid, intentId).slice(0, 30)
      : randomBytes(15).toString('hex'))
    const order = { openid, productId: card.productId, cardId, days: card.days, price: card.price, appid, env: config.env,
      productVersion: card.productVersion, platform }
    const reservation = modern
      ? await attempts.reserve(legacyNumber, order, options, center.capabilities(), syncV2.probe)
      : await checkout.reserve(legacyNumber, order)
    if (reservation && (!modern || reservation.pendingOrder || !reservation.tradeId)) return reservation
    const outTradeNo = modern ? reservation.tradeId : legacyNumber
    return { ...(modern ? reservation : {}), ...signCheckout(config, user.session_key, card, outTradeNo) }
  }

  function acknowledged(now = Date.now()) {
    return { needsDeliveryAck: false, ackLeaseUntil: 0, updatedAt: now,
      reviewReason: '', lookupFailures: 0, ...schedule('delivered', now) }
  }

  async function ownedOrder(openid, orderId) {
    if (typeof openid !== 'string' || !openid || !attempts.validId(orderId)) return null
    const order = await read(doc(db, 'orders', orderId))
    return order && order.env === 0 && openid === order.openid &&
      (!order.appid || order.appid === appIdentity()) ? order : null
  }

  // Only a signed status 0/1 can set unpaid. A client cancellation alone never
  // releases a pending checkout. checkUnpaid is used internally before a retry.
  async function syncOrder(openid, orderId, options = {}) {
    const order = await ownedOrder(openid, orderId)
    if (!order) return { state: 'unknown' }
    return syncKnownOrder(order, orderId, { ...options, fromTimer: false })
  }

  async function receiptOrder(openid, tradeId) {
    const appid = configuration()?.appId
    const location = await attempts.locate({ openid, appid }, tradeId)
    if (location) return { order: { ...location.row, _id: location.id }, attempt: location.a }
    const order = await ownedOrder(openid, tradeId)
    // A V2 order without a binding must never be treated as a legacy trade.
    return order && !order.protocol ? { order } : {}
  }

  async function syncDeliveryEvent(event) {
    const { OpenId, OutTradeNo, Env, GoodsInfo, WeChatPayInfo } = event
    const { order } = await receiptOrder(OpenId, OutTradeNo)
    if (!order) return { state: 'unknown' }
    if (Env !== order.env) return { state: 'invalid', reason: 'environment' }
    if (!GoodsInfo || !order.productId || GoodsInfo.ProductId !== order.productId) {
      return { state: 'invalid', reason: 'product' }
    }
    if (GoodsInfo.Quantity !== undefined && ![1, '1'].includes(GoodsInfo.Quantity)) {
      return { state: 'invalid', reason: 'quantity' }
    }
    const delivery = { paymentInfo: WeChatPayInfo }
    const result = await syncKnownOrder(order, order._id || OutTradeNo, { tradeId: OutTradeNo }, delivery)
    return delivery.reference ? { ...result, reference: delivery.reference } : result
  }

  async function syncKnownOrder(order, orderId, options = {}, delivery) {
    if (order.env !== 0) return { state: 'unknown', verified: false }
    if (order.protocol === 2) return syncV2.sync(order, orderId, options, delivery)
    return syncLegacy(order, orderId, options, delivery)
  }

  return { products, paymentEnv, createOrder, syncOrder, syncKnownOrder, syncDeliveryEvent, syncRefundEvent, recalculate, applyOrder,
    refunds:createRefundCommands({configuration,channel,receiptOrder,confirmRefund}),
    configured: () => Boolean(configuration()) }
}

module.exports = { createPayment, createSync, createLedger, createReconciliation }

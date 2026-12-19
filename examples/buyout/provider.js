'use strict'
// Offline transport. Verify the real adapter's payment and lookup signatures,
// then serve synthetic receipts. Never register a cloud handler from here.
const { createHmac, randomBytes } = require('node:crypto')
const { wechat: { createXpayClient }, notifications: { normalizeNotification } } = require('../..')

function createProvider({ appid, openid, env }, validTradeId) {
  const secret = () => randomBytes(24).toString('hex')
  const session = secret()
  const config = { appId: appid, appKey: secret(), secret: secret(), offerId: 'offline', env }
  const sign = (key, body) => createHmac('sha256', key).update(body).digest('hex')
  const sales = new Map()
  const records = new Map()
  let lookups = 0
  const reply = data => ({ ok: true, json: async () => structuredClone(data) })
  const channel = createXpayClient(async (url, { body }) => {
    if (url.pathname === '/sns/jscode2session') return reply({ openid, session_key: session })
    if (url.pathname === '/cgi-bin/stable_token') return reply({ access_token: 'offline', expires_in: 3600 })
    const query = JSON.parse(body)
    if (url.pathname !== '/xpay/query_order' || query.openid !== openid || query.env !== env ||
        url.searchParams.get('pay_sig') !== sign(config.appKey, url.pathname + '&' + body)) {
      throw Error('UNEXPECTED_LOOKUP')
    }
    lookups++
    return reply({ order: records.get(query.order_id || query.wx_order_id) })
  })
  function accept({ orderId, tradeId, signData, paySig, signature }) {
    const quote = JSON.parse(signData)
    if (quote.outTradeNo !== tradeId || signature !== sign(session, signData) ||
        paySig !== sign(config.appKey, 'requestVirtualPayment&' + signData)) throw Error('INVALID_CHECKOUT')
    sales.set(tradeId, { orderId, quote })
    return { orderId, tradeId, amount: quote.goodsPrice }
  }
  function notify(event) {
    const notice = normalizeNotification({ MsgType: 'event', OpenId: openid, Env: env, ...event },
      { APPID: appid, SOURCE: 'wx_paycallback' }, appid, validTradeId)
    if (!notice?.payload) throw Error('INVALID_EVENT')
    return notice.payload
  }
  function delivery({ tradeId, orderId, amount }) {
    const sale = sales.get(tradeId)
    if (!sale || sale.orderId !== orderId || sale.quote.goodsPrice !== amount) throw Error('PAYMENT_DETAILS_MISMATCH')
    if (!records.has(tradeId)) {
      const payment = {
        order_id: tradeId, wx_order_id: 'platform-' + tradeId, wxpay_order_id: 'payment-' + tradeId, channel_order_id: 'channel-' + tradeId,
        env_type: 1, order_type: 0, status: 3, paid_time: Math.floor(Date.now() / 1000),
        paid_fee: amount, order_fee: amount, left_fee: amount,
        biz_meta: JSON.stringify({ attach: sale.quote.attach })
      }
      records.set(tradeId, payment)
      records.set(payment.wx_order_id, payment)
    }
    return notify({ Event: 'xpay_goods_deliver_notify', OutTradeNo: tradeId,
      GoodsInfo: { ProductId: sale.quote.productId, Quantity: 1 } })
  }
  function refund({ tradeId, orderId }, total) {
    const paid = records.get(tradeId)
    if (!paid || sales.get(tradeId).orderId !== orderId || !Number.isSafeInteger(total) ||
        total <= 0 || total > paid.paid_fee) throw Error('REFUND_DETAILS_MISMATCH')
    const id = 'refund-' + tradeId + '-' + total
    if (!records.has(id)) {
      const delta = total - (paid.paid_fee - paid.left_fee)
      if (delta <= 0) throw Error('REFUND_DETAILS_MISMATCH')
      paid.status = 5
      paid.left_fee -= delta
      paid.refund_info ??= { refund_order: [] }
      paid.refund_info.refund_order.push(id)
      records.set(id, { wx_order_id: id, refund_fee: delta, order_type: 1, status: 8, env_type: 1,
        paid_time: Math.floor(Date.now() / 1000), refund_info: { mch_pay_order: tradeId, pay_order: paid.wx_order_id } })
    }
    const item = records.get(id)
    return notify({ Event: 'xpay_refund_notify', MchOrderId: tradeId, WxOrderId: paid.wx_order_id,
      WxRefundId: id, RetCode: '0', RefundFee: String(item.refund_fee), RefundSuccTimestamp: item.paid_time })
  }
  return { configuration: () => config, channel, accept, delivery, refund, activity: () => ({ issued: sales.size, lookups }) }
}

module.exports = { createProvider }

'use strict'
const { createHmac } = require('node:crypto')

const notifyPath = '/xpay/notify_provide_goods'
const hmac = (secret, message) => createHmac('sha256', secret).update(message).digest('hex')

function signCheckout(config, sessionKey, card, outTradeNo) {
  const signData = JSON.stringify({
    offerId: config.offerId, buyQuantity: 1, env: config.env, currencyType: 'CNY',
    productId: card.productId, goodsPrice: card.price, outTradeNo, attach: card.id
  })
  return {
    outTradeNo, paymentEnv: config.env, mode: 'short_series_goods', signData,
    paySig: hmac(config.appKey, 'requestVirtualPayment&' + signData),
    signature: hmac(sessionKey, signData)
  }
}

// Cache a token and a single in-flight request per active configuration. A
// credential switch detaches the entire slot, including pending responses.
function createXpayClient(request = (...args) => fetch(...args)) {
  let currentSlot
  function tokenSlot(config) {
    if (currentSlot?.appId !== config.appId || currentSlot?.secret !== config.secret) {
      currentSlot = { appId: config.appId, secret: config.secret }
    }
    return currentSlot
  }

  async function wechat(path, params, body) {
    const url = new URL(path, 'https://api.weixin.qq.com')
    url.search = new URLSearchParams(params).toString()
    const response = await request(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body,
      signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) throw new Error('WECHAT_HTTP_' + response.status)
    // The delivery acknowledgement API can return an empty success body.
    const raw = path === notifyPath && response.text ? await response.text() : null
    const result = raw === null ? await response.json() : JSON.parse(raw.trim() || '{}')
    // Only this exact lookup result is a missing-record signal. In production
    // the signal alone is never proof of nonpayment.
    if (path === '/xpay/query_order' && result.errcode === 268490002 &&
        !result.order && /^数据不存在(?:\s+rid:\s*[a-z0-9-]+)?\s*$/i.test(result.errmsg)) {
      throw new Error('XPAY_ORDER_NOT_FOUND')
    }
    if (result.errcode) throw new Error('WECHAT_API_' + result.errcode)
    return result
  }

  async function token(config, slot) {
    if (slot.accessToken && slot.accessToken.until > Date.now()) return slot.accessToken.value
    if (slot.tokenRequest) return slot.tokenRequest
    slot.tokenRequest = wechat('/cgi-bin/stable_token', {}, JSON.stringify({
      grant_type: 'client_credential', appid: config.appId, secret: config.secret, force_refresh: false
    })).then(result => {
      if (!result.access_token || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
        throw new Error('WECHAT_TOKEN_MISSING')
      }
      slot.accessToken = { value: result.access_token, until: Date.now() + (result.expires_in - 60) * 1000 }
      return slot.accessToken.value
    })
    try {
      return await slot.tokenRequest
    } finally {
      slot.tokenRequest = undefined
    }
  }

  async function xpay(config, path, payload) {
    const body = JSON.stringify(payload)
    const slot = tokenSlot(config)
    // Sign the exact request bytes for both queries and delivery acknowledgements.
    const params = { pay_sig: hmac(config.appKey, path + '&' + body) }
    for (let attempt = 0; ; attempt++) {
      const current = await token(config, slot)
      try {
        return await wechat(path, { access_token: current, ...params }, body)
      } catch (error) {
        if (!/^WECHAT_API_(40001|40014|42001)$/.test(error.message)) throw error
        if (slot.accessToken && slot.accessToken.value === current) slot.accessToken = undefined
        if (attempt) throw error
      }
    }
  }

  async function queryOrder(config, order, lookup) {
    const result = await xpay(config, '/xpay/query_order', { openid: order.openid, env: order.env, ...lookup })
    if (!result.order) throw new Error('WECHAT_ORDER_MISSING')
    // WeChat uses env=0 on live requests but env_type=1 in live query results.
    if ((result.order.env_type !== undefined && result.order.env_type !== 1) ||
        (result.order.openid !== undefined && result.order.openid !== order.openid)) {
      throw new Error('PAYMENT_DETAILS_MISMATCH')
    }
    return result.order
  }

  function acknowledge(config, tradeId) {
    return xpay(config, notifyPath, { order_id: tradeId, env: config.env })
  }
  function checkoutSession(config, code) {
    return wechat('/sns/jscode2session', {
      appid: config.appId, secret: config.secret, js_code: code, grant_type: 'authorization_code'
    })
  }
  return { queryOrder, acknowledge, checkoutSession, signCheckout }
}

module.exports = { createXpayClient }

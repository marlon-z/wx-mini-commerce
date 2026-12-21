'use strict'
const { createHmac } = require('node:crypto')

const notifyPath = '/xpay/notify_provide_goods'
const REFUND_PATH = '/xpay/refund_order'
const REFUND_REFUSALS = new Set([268490002, 268490013, 268490016])
const hmac = (secret, message) => createHmac('sha256', secret).update(message).digest('hex')

class WechatApiError extends Error {
  constructor(path, errcode) {
    super('WECHAT_API_' + errcode)
    this.path = path
    this.errcode = errcode
  }
}

function refundFailure(code, errcode) {
  const error = new Error(code)
  error.code = code
  if (Number.isSafeInteger(errcode)) error.errcode = errcode
  return error
}

const identifier = value => typeof value === 'string' && /^\S+$/.test(value)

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
      ...(path === REFUND_PATH ? { redirect: 'error' } : {}),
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
    if (result.errcode) throw new WechatApiError(path, result.errcode)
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
    // Sign the exact bytes sent to WeChat.
    const params = { pay_sig: hmac(config.appKey, path + '&' + body) }
    for (let attempt = 0; ; attempt++) {
      const current = await token(config, slot)
      try {
        return await wechat(path, { access_token: current, ...params }, body)
      } catch (error) {
        if (!/^WECHAT_API_(40001|40014|42001)$/.test(error.message)) throw error
        if (slot.accessToken && slot.accessToken.value === current) slot.accessToken = undefined
        // A refund must be reconciled under its original ID before any further action.
        if (path === REFUND_PATH || attempt) throw error
      }
    }
  }

  // The caller verifies the ordinary payment and reserves a unique refund ID
  // before sending. Amounts are integer fen. Acceptance is not a successful refund.
  async function refundOrder(config, input) {
    const { openid, order_id, refund_order_id, left_fee, refund_fee, refund_reason, pay_wx_order_id } = input || {}
    if (config?.env !== 0 || ![config.appId, config.secret, config.appKey, openid].every(identifier) ||
        (input.env !== undefined && input.env !== 0) || (input.order_type !== undefined && input.order_type !== 0) ||
        (pay_wx_order_id !== undefined && !identifier(pay_wx_order_id)) ||
        typeof order_id !== 'string' || !/^(?!_)[A-Za-z0-9_|*@-]{8,32}$/.test(order_id) ||
        typeof refund_order_id !== 'string' || !/^[A-Za-z0-9_-]{8,32}$/.test(refund_order_id) || refund_order_id === order_id ||
        !Number.isSafeInteger(left_fee) || !Number.isSafeInteger(refund_fee) || refund_fee <= 0 || refund_fee > left_fee ||
        typeof refund_reason !== 'string' || !/^[0-5]$/.test(refund_reason)) {
      throw refundFailure('REFUND_REJECTED')
    }
    let result
    try {
      result = await xpay(config, REFUND_PATH, {
        openid, order_id, refund_order_id, left_fee, refund_fee, biz_meta: '', refund_reason, req_from: '1', env: 0
      })
    } catch (error) {
      // Never classify a token error, HTTP failure or message text as a definitive rejection.
      const code = error instanceof WechatApiError && error.path === REFUND_PATH ? error.errcode : undefined
      throw refundFailure(REFUND_REFUSALS.has(code) ? 'REFUND_REJECTED' : 'REFUND_UNCERTAIN', code)
    }
    if (result.errcode !== 0 || result.pay_order_id !== order_id || result.refund_order_id !== refund_order_id ||
        !identifier(result.pay_wx_order_id) || !identifier(result.refund_wx_order_id) ||
        result.pay_wx_order_id === result.refund_wx_order_id ||
        (pay_wx_order_id !== undefined && result.pay_wx_order_id !== pay_wx_order_id)) {
      throw refundFailure('REFUND_UNCERTAIN')
    }
    return result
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
  return { queryOrder, refundOrder, acknowledge, checkoutSession, signCheckout }
}

module.exports = { createXpayClient }

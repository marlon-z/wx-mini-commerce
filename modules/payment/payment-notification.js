'use strict'

// XML push fields may arrive as decimal strings. Never turn an absent or
// malformed RetCode into a successful refund.
function pushInteger(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(value)) return value
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : value
}

// SOURCE, APPID and sender belong to the platform invocation, not the body.
// Legacy platform pushes can identify the source as wx_unknown. The buyer
// comes from OpenId and must still match both the stored and queried orders.
function normalizeNotification(event, wx, appid, validTradeId, local = false) {
  const refund = event.Event === 'xpay_refund_notify'
  if (!refund && event.Event !== 'xpay_goods_deliver_notify') return null
  const source = local && wx.SOURCE === undefined ? [] :
    String(wx.SOURCE || '').split(',').map(part => part.trim().toLowerCase())
  const indirect = source.some(part => !part || ['wx_client', 'wx_devtools', 'wx_localdebug', 'scf', 'wx_trigger'].includes(part))
  const sender = wx.sender || wx.OPENID
  const env = event.Env === '0' ? 0 : event.Env
  const id = refund ? event.MchOrderId : event.OutTradeNo
  if (Object.hasOwn(event, 'action') || indirect || !appid || (wx.APPID && wx.APPID !== appid) ||
      (sender && sender !== event.OpenId && sender !== event.FromUserName) ||
      (event.MsgType && event.MsgType !== 'event') || (env !== 0 && !(refund && env === undefined)) ||
      typeof event.OpenId !== 'string' || !event.OpenId || !validTradeId(id)) return { invalid: true }
  const payload = { ...event, Env: env }
  if (refund) {
    payload.RefundFee = pushInteger(event.RefundFee)
    payload.RetCode = pushInteger(event.RetCode)
  }
  return { payload, refund, numericText: refund && (typeof event.RefundFee === 'string' || typeof event.RetCode === 'string') }
}

module.exports = { normalizeNotification }

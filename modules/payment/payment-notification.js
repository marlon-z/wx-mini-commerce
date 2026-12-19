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


async function receivePayment({event,wx,appid,validTradeId,local=false,payment,track=async()=>{}}) {
  const notice = normalizeNotification(event, wx, appid, validTradeId, local)
  if (!notice) return { error: 'INVALID_TRIGGER' }
  if (notice.invalid) return { ErrCode: -1, ErrMsg: 'invalid' }
  const { refund, numericText, payload } = notice
  try {
    const result = refund
      ? await payment.syncRefundEvent(payload.OpenId, payload)
      : await payment.syncDeliveryEvent(payload)
    const synced = refund ? result.acknowledged : result.verified !== false && ['delivered', 'refunded'].includes(result.state)
    console.log('[会员支付推送]', JSON.stringify({ event: payload.Event, state: result.state, reason: result.reason,
      acknowledged: !!synced, ...(refund ? { numericText } : { reference: result.reference }) }))
    await track({ ok: !!synced, refund })
    return { ErrCode: synced ? 0 : -1, ErrMsg: synced ? 'success' : 'retry' }
  } catch (error) {
    await track({ ok:false, refund })
    const reason = ['PAYMENT_DETAILS_MISMATCH', 'REFUND_DETAILS_MISMATCH', 'XPAY_ORDER_NOT_FOUND'].includes(error?.message)
      ? error.message : undefined
    console.warn('[会员支付推送]', JSON.stringify({ event: payload.Event, result: 'retry', reason }))
    return { ErrCode: -1, ErrMsg: 'retry' }
  }
}

module.exports={normalizeNotification,receivePayment}

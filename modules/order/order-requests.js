'use strict'
// Host provides the catalog, issuer and ledger. No platform credential or
// user-supplied timestamp participates in this request router.
module.exports = function createOrderRequests({
  db, doc, key, read, entitlement, payment, center, attempts, memberDetails = () => ({}), ledger, checkout, iosEnabled
}) {
  function orderContext(openid, appid, rights, cards) {
    return { openid, appid, env: 0, now: Date.now(), cards, permanent: entitlement(rights).permanent,
      capabilities: center.capabilities() }
  }

  async function contextFor(openid, appid) {
    const [rights, cards] = await Promise.all([read(doc(db, 'rights', key(openid))),
      payment.products(appid, openid)])
    return orderContext(openid, appid, rights, cards)
  }


  async function handle(event,{OPENID,APPID}) {
    const action = event.action
    let result
    if (action === 'createOrder') {
      result = await payment.createOrder(OPENID, APPID, event.cardId, event.code, event.expectedEnv, event.intentId, event)
    } else if (action === 'orderHistory') {
      if (event.orderProtocol === 2 && center.capabilities().orderCenterV2) {
        const ctx = await contextFor(OPENID, APPID)
        ctx.legacyOnly = event.numberedTrades !== true
        result = { ...await center.history(ctx, event), cards: ctx.cards, capabilities: ctx.capabilities,
          paymentEnv: payment.paymentEnv(APPID), iosPurchases: iosEnabled() }
      } else result = await checkout.history(OPENID, event.cursor)
    } else if (action === 'hideOrder' || action === 'checkoutExited') {
      if (event.orderProtocol !== 2) return attempts.stale()
      const user = { openid: OPENID, appid: APPID }
      result = action === 'hideOrder' ? await center.hide(orderContext(OPENID, APPID), event) :
        await attempts.signal(user, event)
    } else if (action === 'syncOrder' || action === 'closeOrder') {
      const modern = event.orderProtocol === 2 && center.capabilities().orderCenterV2
      if (action === 'closeOrder') {
        if (!modern) return attempts.stale()
        const request = await attempts.signal({ openid: OPENID, appid: APPID }, event, true)
        if (request.error) return request
        const row = request.row
        // A replay of a successful close may race a late credit. In that case
        // fetch the actual receipt and return the current rights below.
        if (row.state === 'closed' && !row.paymentVerifiedAt) {
          const ctx = orderContext(OPENID, APPID)
          return { ...ledger.observed(row), cancelled: true,
            order: center.view(row, ctx), serverNow: ctx.now }
        }
      } else if (modern && event.submitted === true) {
        const hint = await attempts.submitted({ openid: OPENID, appid: APPID }, event.orderId, event.tradeId)
        if (hint.error) return hint
      } else if (modern && event.exitReason !== undefined) {
        // Retry an interrupted exit notification on the next normal lookup.
        // This only records intent. Settlement always uses the signed query.
        const request = await attempts.signal({ openid: OPENID, appid: APPID }, {
          orderId: event.orderId, tradeId: event.tradeId, reason: event.exitReason
        })
        if (request.error) return request
      }
      result = await payment.syncOrder(OPENID, event.orderId, {
        tradeId: modern ? event.tradeId : undefined,
        cancelled: event.cancelled === true, checkUnpaid: true
      })
      result = await checkout.confirmCancellation(OPENID, event.orderId, result)
      if (result.verified !== false && ['delivered', 'refunded'].includes(result.state)) {
        const rights = await read(doc(db, 'rights', key(OPENID)))
        const now = Date.now()
        result.rights = { ...entitlement(rights, now), ...(modern && memberDetails(rights, now)) }
      }
      if (modern && result.state !== 'unknown') {
        const row = await read(doc(db, 'orders', event.orderId))
        if (!row || row.openid !== OPENID || (row.appid && row.appid !== APPID) || row.env !== 0) {
          return { state: 'unknown' }
        }
        // Only actions on a live, unpaid row need current prices and membership.
        const ctx = attempts.manageable(row, event.orderId) && !attempts.expirable(row, event.orderId, Date.now())
          ? await contextFor(OPENID, APPID) : orderContext(OPENID, APPID, result.rights)
        result.order = center.view({ ...row, _id: event.orderId }, ctx)
        result.serverNow = ctx.now
        if (result.order.status === 'paid' && result.state === 'closed') {
          result.state = 'pending'
          result.verified = false
        }
      }
    } else return {error:'UNKNOWN_ACTION'}
    return result
  }
  return {handle,sales:{orderContext,payment,center,checkout,iosEnabled}}
}

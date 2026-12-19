const { validOrderId: isOrderId, isTradeId, isNumbered } = require('./identifiers')
const { remaining, countdown } = require('./checkout-deadline')
const { orderState } = require('./order-state')

function supportsApplePayment(version) {
  const [major, minor, patch] = String(version || '').split('.').map(part => parseInt(part, 10))
  return major > 8 || (major === 8 && (minor > 0 || (minor === 0 && patch >= 68)))
}

function sameQuote(card, row) {
  return row.cardId === card.id && row.productId === card.productId &&
    row.price === card.price && row.days === card.days
}

// One instance per application and environment. The session is an opaque
// identity for duplicate taps, confirmation invalidation and late callbacks.
function createCheckout({
  storage, cashier, call, ui, device, appInfo, now: clock = () => Date.now(),
  describe: translate = code => code, onFailure = () => {}
}) {
  const { clearSettled } = storage
  // Missing translations must never turn a failed guard into permission.
  const describe = code => translate(code) || code
  const interrupted = Error('CASHIER_INTERRUPTED')

  // A success may arrive after the session lost its native callback. Keep it
  // attached to the exact signed trade, even if a different order is open.
  function withSubmission(row, refs) {
    if (!row || row.status !== 'unpaid' || row.reviewReason) return row
    const awaiting = refs ? refs.some(item => item.submitted && item.orderId === row.orderId && item.tradeId === row.tradeId)
      : storage.submitted(row.orderId, row.tradeId)
    return awaiting ? { ...row, status: 'verifying', checking: true, canClose: false, canResume: false, canReplace: false } : row
  }

  async function requestPayment(session, data, reference, independent) {
    let timeout
    let timedOut = false
    let received = false
    try {
      await new Promise((resolve, reject) => {
        // A missing native callback is ambiguous, never a cancellation.
        const stop = () => {
          timedOut = true
          reject(interrupted)
        }
        ui.waiting(session, stop, independent)
        timeout = setTimeout(stop, independent ? 15000 : 120000)
        cashier.open({
          ...data,
          success: () => {
            if (received) return
            received = true
            if (independent) storage.submitted(reference.orderId, reference.tradeId, true)
            if (!timedOut) return resolve()
            if (!reference) return
            Promise.resolve().then(() => {
              if (ui.visible(session) && ui.latePayment) {
                const handled = ui.latePayment(session, reference)
                if (handled !== false) return handled
              }
              return syncOrder(reference, { ...reference, submitted: true })
            }).catch(() => { /* The durable order remains recoverable. */ })
          },
          fail: error => {
            if (received) return
            received = true
            if (!timedOut) return reject(error)
            if (!independent) return
            const exit = checkoutFailure(error)
            if (exit.cancelled || exit.notStarted) reportExit(reference, exit.cancelled ? 'cancelled' : 'not_started')
          }
        }, reference)
      })
    } finally {
      clearTimeout(timeout)
      ui.endWaiting(session)
    }
  }

  const creatingOrders = new Set()
  // Only a successful native submission earns this budget, once per checkout.
  // Leave regular visits, cancelled payments and historical orders at one lookup.
  const orderFollowupDelays = [5000, 15000, 40000, 60000]

  // Keep SDK diagnostics out of the session. A failure still needs a signed
  // lookup of the original order before another checkout can be offered.
  function checkoutFailure(error) {
    if (error === interrupted) return { interrupted: true }
    const code = Number(error && (error.errCode || error.err_code))
    const message = String(error && (error.errMsg || error.err_msg) || '')
    const cancelMessage = /^(?:requestVirtualPayment:)?(?:fail\s+)?(?:user\s+)?cancel(?:led|ed)?$/i
    if (code === -2 || (!Number.isSafeInteger(code) && cancelMessage.test(message.trim()))) return { cancelled: true }
    if (Number.isSafeInteger(code)) onFailure(code)
    if (code === -15007) return { paymentIssue: describe('LOGIN_EXPIRED'), notStarted: true }
    if (code === -15013) return { paymentIssue: describe('PRICE_CHANGED') }
    if ([-15010, -15014, -15018].includes(code)) return { paymentIssue: describe('PRODUCT_UNAVAILABLE') }
    if (code === -15002) return { paymentIssue: describe('CHECK_PREVIOUS') }
    return { paymentIssue: describe('PAYMENT_FAILED') }
  }

  function checkoutIssue(env, iosPurchases) {
    if (env !== 0) return describe('UNAVAILABLE')
    try {
      const info = device()
      if (info && info.platform === 'ios') {
        if (iosPurchases !== true) return describe('IOS_DISABLED')
        const system = /^(?:(?:iOS|iPadOS)\s*)?(\d+)(?:\.|$)/i.exec(String(info.system || '').trim())
        if (system && Number(system[1]) < 15) return describe('UPGRADE_IOS')
        const app = appInfo ? appInfo(info) : info
        if (!supportsApplePayment(app.version)) return describe('UPGRADE_IOS_APP')
      }
    } catch (_) { return describe('DEVICE_UNAVAILABLE') }
    if (!cashier.supported()) return describe('UPGRADE_APP')
    return ''
  }

  function v2QuoteIssue(order, card, mode, row, now) {
    if (!isTradeId(order.tradeId, order.orderId) || order.tradeId !== order.outTradeNo || !card.productId ||
        !Number.isSafeInteger(order.expiresAt) || !Number.isSafeInteger(order.serverNow) ||
        order.expiresAt <= order.serverNow || order.expiresAt <= now) return true
    const numbered = isNumbered(order.orderId)
    if (mode === 'resume') {
      return order.orderId !== row.orderId || order.tradeId === row.tradeId ||
        order.tradeId === row.orderId || order.expiresAt !== row.expiresAt ||
        (numbered && (!isTradeId(row.tradeId, row.orderId) ||
          Number(order.tradeId.slice(-2)) !== Number(row.tradeId.slice(-2)) + 1))
    }
    const firstTrade = numbered ? order.orderId + '-01' : order.orderId
    return order.tradeId !== firstTrade || (row && row.orderId === order.orderId)
  }

  // Check both the order and the signed payload without rewriting signed bytes.
  function checkQuote(order, card, iosPurchases) {
    const invalid = describe('QUOTE_INVALID')
    if (!order || order.mode !== 'short_series_goods' || !isTradeId(order.outTradeNo, order.orderId || order.outTradeNo) ||
        !order.paySig || !order.signature || typeof order.signData !== 'string') return invalid
    let quote
    try { quote = JSON.parse(order.signData) } catch (_) { return invalid }
    if (!quote || quote.outTradeNo !== order.outTradeNo ||
        typeof quote.offerId !== 'string' || !quote.offerId.trim() ||
        typeof quote.productId !== 'string' || !quote.productId.trim() ||
        (card.productId && quote.productId !== card.productId) ||
        quote.goodsPrice !== card.price || quote.buyQuantity !== 1 ||
        quote.currencyType !== 'CNY' || quote.attach !== card.id) return invalid
    if (quote.env !== 0 || order.paymentEnv !== 0) return describe('QUOTE_CHANGED')
    return checkoutIssue(quote.env, iosPurchases)
  }

  const intentId = () => 'checkout_' + clock().toString(36) + '_' + Math.random().toString(36).slice(2)
  const expired = () => Error(describe('ORDER_STALE'))

  function cashierPlatform(status) {
    const issue = checkoutIssue(status.paymentEnv, status.iosPurchases)
    if (issue) throw Error(issue)
    if (status.permanent) throw expired()
    const info = device()
    const platform = info && info.platform
    if (!platform) throw Error(describe('DEVICE_UNAVAILABLE'))
    return platform
  }

  async function confirmPurchase(session, card, status, mode, row, now) {
    if (!ui.visible(session)) return
    const independent = status.capabilities.independentOrders === true
    if (row) {
      const view = orderState(withSubmission(row), now())
      const same = sameQuote(card, row)
      const resume = same && view.canResume && status.capabilities.resumeOrders
      const replace = view.canReplace && status.capabilities.replaceOrders
      if ((!independent && status.pendingOrder !== row.orderId) || (!resume && !replace)) throw expired()
      if (mode === 'choose') {
        if (!independent && resume && replace) {
          mode = await ui.confirm(session, { mode: 'choose', card, time: countdown(row, now()) })
          if (!mode) return
        } else mode = resume ? 'resume' : 'replace'
      }
      if (!remaining(row, now()) || (mode === 'resume' ? !resume : mode !== 'replace' || !replace)) throw expired()
    } else if ((!independent && status.pendingOrder) || mode !== 'buy') throw expired()
    const confirmed = await ui.confirm(session, { mode, card, row, status })
    if (confirmed !== 'confirm' || !ui.visible(session)) return
    return mode
  }

  async function reportExit(reference, reason) {
    const { orderId, tradeId } = reference
    if (!isTradeId(tradeId, orderId)) return
    try {
      await call('checkoutExited', { orderId, tradeId, reason, orderProtocol: 2 })
    } catch (error) {
      if (error && error.code === 'STALE_ORDER') return
      // No retry timer. Keep an in-memory fallback for full local storage.
      reference.exitReason = reason
      storage.exitNotice(orderId, tradeId, reason)
    }
  }

  async function startCheckout(session, card, status, mode = 'buy', row = null) {
    if (!status || status.paymentEnv !== 0) throw expired()
    const key = storage.orderKey()
    const v2 = !!(status.capabilities && status.capabilities.orderCenterV2)
    const independent = v2 && status.capabilities.independentOrders === true
    const guard = independent ? (row && row.orderId) || session : key
    if (!key || creatingOrders.has(guard)) throw Error(describe('ORDER_BUSY'))
    const epoch = ui.epoch(session)
    const current = () => ui.visible(session) && epoch === ui.epoch(session)
    const now = () => clock() + (status.offset || 0)
    if (!v2 && mode !== 'buy') throw expired()
    let existing
    try { existing = storage.pending(key)[0] } catch (_) {
      throw Error(describe('STORAGE_READ'))
    }
    if (!independent && existing && !row) return { ...existing, recovered: true }
    creatingOrders.add(guard)
    try {
      const checkWindow = () => {
        if ((row && (!remaining(row, now()) || storage.submitted(row.orderId, row.tradeId))) ||
            (status.active && status.expiresAt && status.expiresAt <= now())) {
          throw expired()
        }
      }
      let platform
      if (v2) {
        platform = cashierPlatform(status)
        if (!card.enabled || !card.productId) throw expired()
        mode = await confirmPurchase(session, card, status, mode, row, now)
        if (!mode || !current()) return
        checkWindow()
        storage.preflight(key, row && row.orderId, independent)
      }
      const { code } = await cashier.login()
      if (!current()) return
      const intent = { cardId: card.id, expectedEnv: 0 }
      if (v2) {
        checkWindow()
        if (cashierPlatform(status) !== platform) throw expired()
        Object.assign(intent, { orderProtocol: 2, platform, expectedPrice: card.price, productVersion: card.productVersion || card.version || 0 })
        if (independent) intent.numberedTrades = true
        if (row) {
          intent.version = row.version
          intent[mode === 'resume' ? 'resumeOrderId' : 'replaceOrderId'] = row.orderId
        }
      }
      const requestKey = JSON.stringify(intent)
      let request = ui.getIntent(session)
      if (!request || request.requestKey !== requestKey) {
        request = { requestKey, intentId: intentId() }
        ui.setIntent(session, request)
      }
      const order = await call('createOrder', { ...intent, code, intentId: request.intentId })
      ui.setIntent(session, null)
      if (isOrderId(order.pendingOrder)) {
        storage.remember(key, order.pendingOrder, v2 && order.tradeId, undefined, independent)
        return { orderId: order.pendingOrder, tradeId: v2 && order.tradeId, recovered: true }
      }
      const orderId = v2 ? order.orderId : order.outTradeNo
      const tradeId = v2 ? order.tradeId : undefined
      let quoteIssue = checkQuote(order, card, status.iosPurchases)
      if (v2 && !quoteIssue && v2QuoteIssue(order, card, mode, row, now())) {
        quoteIssue = describe('ORDER_STALE')
      }
      if (!isOrderId(orderId)) throw expired()
      const replaced = mode === 'replace' && !quoteIssue && row.orderId
      const persisted = storage.remember(key, orderId, tradeId, replaced, independent)
      const reference = { orderId, tradeId, ...(independent ? { independentOrders: true } : {}),
        ...(replaced ? { replacedOrderId: replaced } : {}) }
      // Never open the cashier on a hidden session or without a recoverable ID.
      if (!current() || quoteIssue || !persisted) {
        if (v2) await reportExit(reference, 'not_started')
        return { ...reference, quoteIssue, storageFailed: !persisted, cancelled: !v2, notStarted: true }
      }
      if (ui.cashierStarting) {
        ui.cashierStarting(session, reference, card, { serverNow: order.serverNow, expiresAt: order.expiresAt })
      }
      try {
        const data = { mode: order.mode, signData: order.signData, paySig: order.paySig, signature: order.signature }
        await requestPayment(session, data, v2 && reference, independent)
        if (independent && !ui.visible(session)) {
          syncOrder(reference, { ...reference, submitted: true }).catch(() => {})
        }
        return { ...reference, submitted: true }
      } catch (error) {
        const result = checkoutFailure(error)
        if (v2 && (result.cancelled || result.notStarted)) {
          await reportExit(reference, result.cancelled ? 'cancelled' : 'not_started')
        }
        return { ...reference, ...result }
      }
    } finally {
      creatingOrders.delete(guard)
    }
  }

  const queries = new Map()
  function syncOrder(row, options = {}) {
    const { orderId, tradeId } = row
    if (!isOrderId(orderId)) return Promise.reject(expired())
    const data = { orderId, orderProtocol: 2 }
    if (tradeId && !isTradeId(tradeId, orderId)) return Promise.reject(expired())
    if (tradeId) {
      data.tradeId = tradeId
      const exact = options.orderId === orderId && options.tradeId === tradeId
      if ((exact && options.independentOrders && options.submitted === true) || storage.submitted(orderId, tradeId)) data.submitted = true
      else {
        const reason = (exact && options.exitReason) || storage.exitNotice(orderId, tradeId)
        if (reason === 'cancelled' || reason === 'not_started') data.exitReason = reason
      }
    }
    if (options.cancelled && !options.orderId) data.cancelled = true
    const key = storage.orderKey() + JSON.stringify(data)
    if (queries.has(key)) return queries.get(key)
    const result = call('syncOrder', data).then(reply => {
      if (reply.order && reply.order.orderId !== orderId) throw expired()
      if (data.submitted && reply.order && reply.order.tradeId === tradeId && reply.order.status !== 'unpaid') {
        storage.submitted(orderId, tradeId, false)
      }
      const retried = data.exitReason && storage.exitNotice(orderId, tradeId, null)
      if (reply.verified !== false && !reply.reviewReason && !(reply.order && reply.order.checking) &&
          ['closed', 'delivered', 'refunded'].includes(reply.state)) {
        clearSettled(orderId, undefined, tradeId)
      }
      return retried && reply.order && reply.order.tradeId === tradeId
        ? { ...reply, exitRetried: true } : reply
    }, error => {
      // A rejected notice must not poison future plain queries of the order.
      if (data.exitReason && error && error.code === 'STALE_ORDER') storage.exitNotice(orderId, tradeId, null)
      throw error
    }).finally(() => queries.delete(key))
    queries.set(key, result)
    return result
  }

  // One bounded foreground budget per actual native submission. A manual
  // refresh, an interrupted checkout, or a recovered order only needs one call.
  async function confirmOrder(session, row, options, v2) {
    const delays = options.submitted ? [0, 500, 1200] : [0]
    for (const delay of delays) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
      if (!ui.isCurrent(session, row, options)) return
      const data = { orderId: row.orderId }
      if (options.cancelled) data.cancelled = true
      let result
      try {
        // Once the server has acknowledged the success hint, retries only
        // need the lookup. Unreported successes survive in local storage.
        result = await (v2 ? syncOrder(row, delay ? {} : options) : call('syncOrder', data))
      } catch (error) {
        if (delay === delays[delays.length - 1]) throw error
        continue
      }
      if (result.verified === false || result.state !== 'pending' || delay === delays[delays.length - 1]) return result
    }
  }

  // Only older functions may require an extra lookup after a cancelled
  // checkout. Independent orders can be closed or retried right away.
  function exitRecheck(options, result) {
    const row = result && result.order
    if (options.independentOrders || !row || row.protocol !== 2 ||
        !(options.cancelled || options.notStarted || options.closeRequested || result.exitRetried) ||
        (options.tradeId && options.tradeId !== row.tradeId) ||
        result.state !== 'pending' || result.verified === false || !result.unpaid || row.reviewReason ||
        row.status !== 'unpaid' || !row.checking || row.canResume || row.canReplace) return 0
    return clock() + 30100
  }

  async function resumeOrder(session, row) {
    const epoch = ui.epoch(session)
    const status = await call('status', { includeProducts: true, orderProtocol: 2, numberedTrades: true })
    if (!ui.visible(session) || epoch !== ui.epoch(session)) return
    const independent = status.capabilities && status.capabilities.independentOrders === true
    // A different order can lead the member summary. The server will
    // compare the selected row's owner, quote and version in its transaction.
    const fresh = independent && (!status.orderSummary || status.orderSummary.orderId !== row.orderId)
      ? row : status.orderSummary
    const card = status.cards.find(item => item.id === row.cardId)
    if (!card || !fresh || row.orderId !== fresh.orderId || row.version !== fresh.version ||
        !sameQuote(card, row) || !sameQuote(card, fresh)) throw expired()
    const mode = independent && !fresh.canResume && fresh.canReplace ? 'replace' : 'resume'
    const options = await startCheckout(session, card, { ...status, offset: status.serverNow - clock() }, mode, fresh)
    if (!options || (ui.unloaded && ui.unloaded(session))) return
    if (options.submitted && ui.submitted) ui.submitted(session, options)
    let result
    try { result = await confirmOrder(session, options, options, true) } catch (_) { /* Recover on refresh. */ }
    return { result, options, independent, recheckAt: exitRecheck(options, result) }
  }

  return {
    exitRecheck, startCheckout, confirmOrder, resumeOrder, syncOrder, checkoutIssue,
    clearSettled, orderFollowupDelays, withSubmission
  }
}

module.exports = { createCheckout }

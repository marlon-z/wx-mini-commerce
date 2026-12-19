const membership = require('./membership')
const { orderView } = require('./order-view')
const storage = require('./order-storage')
const cashier = require('./cashier')
const { createCheckout, createOrderActions } = require('./commerce-sdk/index')

const options = require('./commerce-options')
const messages = {
  LOGIN_EXPIRED: '登录已过期，请重新打开小程序',
  PRICE_CHANGED: '价格已更新，请重新确认',
  PRODUCT_UNAVAILABLE: '该会员卡暂时无法购买',
  CHECK_PREVIOUS: '请查看原订单的付款结果',
  PAYMENT_FAILED: '暂时无法完成支付',
  UNAVAILABLE: '当前暂时无法购买',
  IOS_DISABLED: 'iOS 购买暂未开放',
  UPGRADE_IOS: '请升级至 iOS 15 或更高版本',
  UPGRADE_IOS_APP: '请升级至微信 8.0.68 或更高版本',
  DEVICE_UNAVAILABLE: '暂时无法发起支付',
  UPGRADE_APP: '请更新微信后购买',
  QUOTE_INVALID: '订单信息异常，请重新确认会员卡和价格',
  QUOTE_CHANGED: '订单信息已更新，请重新确认',
  ORDER_STALE: '订单信息已更新，请刷新后再试。',
  ORDER_BUSY: '暂时无法创建订单，请稍后再试',
  STORAGE_READ: '本机无法读取订单，请检查存储空间后再试。'
}
const describe = code => messages[code] || messages.PAYMENT_FAILED
const call = (action, data) => membership.call(action, data)
const visible = page => !page.unloaded && page.visible !== false
const amount = cents => '¥' + (cents / 100).toFixed(2)

function onCashierReturn(page) {
  const stop = page.stopWaiting
  if (!stop || !page.cashierHidden) return
  page.cashierHidden = false
  clearTimeout(page.cashierReturnTimer)
  page.cashierReturnTimer = setTimeout(() => {
    if (page.stopWaiting === stop && visible(page)) stop()
  }, 1000)
}

// Keep transport diagnostics (including request IDs) out of checkout copy.
function paymentMessage(error, fallback) {
  const message = error && error.message
  return typeof message === 'string' && /^[\u4e00-\u9fff，。？！、]{1,80}$/.test(message) ? message : fallback
}

function pauseConfirmation(page) {
  page.confirmEpoch = (page.confirmEpoch || 0) + 1
  if (page.visible === false && page.independentCashier) page.cashierHidden = true
  if (page.answerPayment) page.answerPayment('')
}

const confirmEvents = {
  onAnswerPayment(event) {
    const { token, choice } = event.currentTarget.dataset
    if (this.answerPayment && this.data.paymentDialog && Number(token) === this.data.paymentDialog.token) {
      this.answerPayment(choice)
    }
  },
  onBlockPaymentScroll() {}
}

// Inline dialogs can be dismissed on expiry or when the page is covered.
// A delayed tap cannot authorize a later confirmation.
let dialogIndex = 0
function ask(page, dialog) {
  if (!visible(page)) return Promise.resolve('')
  const token = ++dialogIndex
  return new Promise(resolve => {
    const done = choice => {
      if (page.answerPayment !== done) return
      page.answerPayment = null
      if (!page.unloaded) page.setData({ paymentDialog: null })
      resolve(choice)
    }
    page.answerPayment = done
    page.setData({ paymentDialog: { ...dialog, token } })
  })
}

function receipt(card, active, mode, old, status) {
  const permanent = options.permanent(card)
  const resume = mode === 'resume'
  const replace = mode === 'replace'
  const title = resume ? '继续支付' : replace ? '确认新建订单' :
    permanent ? (active ? '确认升级永久会员' : '确认开通永久会员') :
      active ? '确认续费会员' : '确认开通会员'
  const description = []
  if (replace) {
    description.push('确认后将关闭原' + old.title + '待付款订单，并创建新订单。')
    if (status.capabilities.independentOrders) description.push('如已扣款，请勿重复支付。')
  } else if (resume && status.capabilities.independentOrders) {
    description.push('如已扣款，请勿重复支付。')
  } else if (!resume && status.capabilities.independentOrders && status.orderSummary &&
      ['verifying', 'paid'].includes(status.orderSummary.status)) {
    description.push('另有订单正在处理，确认后将新建订单。')
  }
  if (permanent && (!resume || active)) {
    description.push('到账即生效。' + (active ? '原会员剩余天数不折抵、不退款。' : ''))
  } else if (!resume) {
    description.push(active ? '从原到期时间顺延。' : '到账后开始计时。')
  }
  if (!resume && options.benefits) {
    const note=options.benefits(card,status)
    if (note) description.push(note)
  }
  if (!resume) description.push('单次购买，不自动扣费。')
  return {
    title, product: card.title + (permanent ? '' : '（' + card.duration + '）'),
    amount: amount(card.price), description: description.join(''), confirm: cashier.confirmationLabel || '确认支付'
  }
}

// Keep the page lifecycle, prompt text and platform APIs in this app.
const ui = {
  visible,
  epoch: page => page.confirmEpoch || 0,
  getIntent: page => page.intent,
  setIntent(page, intent) { page.intent = intent },
  unloaded: page => page.unloaded,
  isCurrent(page, row, options) {
    return !page.unloaded && (page.visible !== false || !!options.cancelled) &&
      (!page.pendingOrder || page.pendingOrder === row.orderId) &&
      (!row.tradeId || !page.pendingTradeId || page.pendingTradeId === row.tradeId)
  },
  confirm(page, { mode, card, status, row, time }) {
    if (mode === 'choose') return ask(page, {
      title: '您有一笔待付款订单', product: card.title, amount: amount(card.price),
      confirm: '继续支付（剩余 ' + time + '）', choose: true
    })
    return ask(page, receipt(card, status.active, mode, row && orderView(row), status))
  },
  cashierStarting(page, reference, card, order) {
    if (typeof page.onCashierStarting === 'function') page.onCashierStarting(reference, card, order)
  },
  waiting(page, stop, independent) {
    page.stopWaiting = stop
    page.independentCashier = independent
  },
  endWaiting(page) {
    clearTimeout(page.cashierReturnTimer)
    page.cashierReturnTimer = null
    page.cashierHidden = page.independentCashier = false
    page.stopWaiting = null
  },
  latePayment(page, ref) { return page.onLatePayment ? page.onLatePayment(ref) : false },
  submitted(page, ref) { if (page.onPaymentSubmitted) page.onPaymentSubmitted(ref) }
}

const checkout = createCheckout({
  storage, cashier, call, ui, describe,
  device: () => wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync && wx.getSystemInfoSync(),
  appInfo: device => wx.getAppBaseInfo ? wx.getAppBaseInfo() : device,
  onFailure: code => console.warn('[会员支付]', JSON.stringify({ status: 'failed', code }))
})
const orders = createOrderActions({ call, storage, checkout, describe })

async function resumeOrder(page, row) {
  const response = await checkout.resumeOrder(page, row)
  if (!response) return
  const { result, options, independent, recheckAt } = response
  const state = result && result.verified !== false && result.state
  const message = result && result.order && result.order.checking && ['refunded', 'delivered'].includes(state)
    ? '还有付款结果待核对，请勿重复支付。' : state === 'delivered' ? '会员权益已到账' :
    state === 'refunded' ? (result.refundPending ? '退款正在处理。' : '本单已退款，会员权益已更新。') :
      options.quoteIssue || options.paymentIssue || (options.storageFailed ? '本机无法保存订单，未打开支付。' :
        recheckAt ? '已退出支付，约 30 秒后自动核对，请勿重复支付。' :
        options.cancelled ? (result && result.order && (result.order.canResume || (independent && result.order.canReplace)) ?
          '已退出支付，可在我的订单继续支付。' : '已退出支付，请查看订单，勿重复支付。') :
          result?.order?.status === 'paid' ? '付款已确认，正在开通会员。' :
            options.submitted ? '正在核验付款结果，请勿重复支付。' :
            '若已扣款，请勿重复支付。')
  return { ...result, message, submitted: !!options.submitted, recheckAt,
    orderId: options.orderId, tradeId: options.tradeId, replacedOrderId: options.replacedOrderId }
}

module.exports = {
  ...checkout, orders, confirmEvents, ask, pauseConfirmation, paymentMessage, onCashierReturn, resumeOrder
}

const { timelinePage } = require('../../utils/timeline')
const { goBack } = require('../../utils/navigation')
const { isSettled, doneWatching } = require('../../utils/commerce-sdk/index')
const payment = require('../../utils/payment')
const { orderView } = require('../../utils/order-view')
const { isOrderId } = require('../../utils/order-storage')
const { deadline, remaining } = require('../../utils/checkout-deadline')
const {shareImage,shareTitle,memberPath}=require('../../utils/commerce-options')
const beijingTime=ms=>ms?new Date(ms+28800000).toISOString().slice(0,16).replace('T',' '):''

const tabs = ['全部', '未完成', '已付款']
const groups = ['all', 'unpaid', 'paid']
const byCreated = (a, b) => b.createdAt - a.createdAt || (a.orderId === b.orderId ? 0 : a.orderId < b.orderId ? 1 : -1)
const targetId = e => e.currentTarget.dataset.id
const titleText = row => row.title + (row.duration ? '（' + row.duration + '）' : '')

// Keep IDs for WeChat attempts and other non-display fields out of setData.
function displayRow(view) {
  const { orderId, status, statusText, amount, countdown, urgent, note, closeDetail, review, checking,
    canHide, canClose, canResume, newOrder, unitPrice, paidCount, partialRefund, refundText } = view
  const multi = paidCount > 1
  const days = view.activeDays
  return {
    orderId, status, statusText, amount, countdown, urgent, note, closeDetail, review, checking, canHide, canClose, canResume, newOrder,
    ...(multi || partialRefund ? { multi, paidCount, unitPrice, partialRefund, refundText,
      activeDaysText: multi && view.days > 0 && Number.isSafeInteger(days) && days >= 0 ? days + ' 天' : '' } : {}),
    title: titleText(view), createdTime: beijingTime(view.createdAt), paidTime: beijingTime(view.paidAt),
    refreshable: view.refreshable,
    warn: review || (checking && !['verifying', 'paid', 'refunding'].includes(status))
  }
}

Page(timelinePage({
  ...payment.confirmEvents,
  data: {
    tabs, tab: 0, rows: [], countText: '', expanded: '', feedback: '',
    loading: '', error: '', busy: false, more: false, navHeight: 64, isApple: false
  },

  onLoad(options = {}) {
    this.orders = new Map()
    this.deadlines = new Set()
    this.focusId = isOrderId(options.orderId) ? options.orderId : null
    try {
      const device = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()
      if (device.platform === 'ios') this.setData({ isApple: true })
    } catch (_) { /* Keep general support available if device information is unavailable. */ }
  },

  async onShow() {
    payment.onCashierReturn(this)
    this.visible = true
    if (this.data.busy || this.data.loading) return
    await this.loadList()
    this.scheduleFollowup()
  },

  onHide() {
    this.visible = false
    this.stopTimers()
    payment.pauseConfirmation(this)
  },

  onUnload() {
    this.onHide()
    this.unloaded = true
    this.orderFollowup = null
    if (this.stopWaiting) this.stopWaiting()
  },

  stopTimers() {
    clearTimeout(this.tick)
    clearTimeout(this.followupTimer)
    this.tick = this.followupTimer = null
  },

  onPageBack() {
    if (this.data.paymentDialog) return payment.pauseConfirmation(this)
    goBack(memberPath||'/pages/member/member')
  },

  onLayout(e) { this.setData({ navHeight: e.detail.height }) },

  // A new signature supersedes the old checkout. Even if the first query
  // fails offline, never re-enable the previous row's actions or trade ID.
  onCashierStarting({ orderId, tradeId, replacedOrderId }, card, order) {
    if (replacedOrderId && order && this.orders.has(replacedOrderId)) {
      const original = this.orders.get(replacedOrderId)
      this.orders.set(replacedOrderId, { ...original, state: 'closed', status: 'closed', closeReason: 'replaced',
        canResume: false, canReplace: false, canClose: false })
      this.orders.set(orderId, { orderId, tradeId, protocol: 2, cardId: card.id, days: card.days,
        price: card.price, productId: card.productId, status: 'unpaid', state: 'pending',
        createdAt: order.serverNow, expiresAt: order.expiresAt })
    }
    const row = this.orders.get(orderId)
    if (row) {
      this.orders.set(orderId, { ...row, tradeId, checking: !this.flags.independentOrders, canResume: false, canReplace: false,
        canClose: false, canRequestClose: false })
      this.render()
    }
  },

  onPaymentSubmitted({ orderId, tradeId }) {
    const row = this.orders.get(orderId)
    if (row && row.tradeId === tradeId && row.status === 'unpaid') {
      this.orders.set(orderId, { ...row, status: 'verifying', checking: true })
      this.render()
    }
  },

  onLatePayment(reference) {
    const { orderId, tradeId } = reference
    const row = this.orders.get(orderId)
    if (!this.visible || !row || row.tradeId !== tradeId) return false
    if (this.data.busy && this.confirmingId === orderId && this.data.paymentDialog) {
      this.latePayment = reference
      payment.pauseConfirmation(this)
      return
    }
    if (this.data.busy || this.data.loading) return false
    this.onPaymentSubmitted({ orderId, tradeId })
    return this.runAction('sync', orderId)
  },

  now() { return Date.now() + (this.offset || 0) },

  view(id) {
    const row = this.orders.get(id)
    if (!row) return
    const view = orderView(row, this.now(), this.cards)
    const allowed = this.flags.orderCenterV2 === true
    view.canResume = !!(allowed && view.canResume && this.flags.resumeOrders && this.deviceAllows)
    view.newOrder = !!(allowed && this.flags.independentOrders && !row.canResume && view.canReplace &&
      this.flags.replaceOrders && this.deviceAllows && this.cards.some(card =>
        card.enabled && card.id === row.cardId && card.days === row.days &&
        card.price === row.price && card.productId === row.productId))
    view.canClose = allowed && view.canClose
    view.canHide = !!(allowed && view.canHide && this.flags.hideOrders)
    if (view.countdown && !view.canResume && !view.newOrder && !view.canClose) {
      view.countdown = ''
      view.note = '当前暂不支持继续支付。若已扣款请勿重复支付。'
    }
    return view
  },

  // Only one foreground timer, irrespective of list length. Send a tiny
  // patch for the currently displayed countdown rather than all order data.
  scheduleTick() {
    clearTimeout(this.tick)
    if (!this.visible) return
    let wait = Infinity
    for (const item of this.data.rows) {
      const row = this.orders.get(item.orderId)
      if (!row || item.status !== 'unpaid' || item.review || !deadline(row)) continue
      const left = remaining(row, this.now())
      // Monitor only deadlines observed while still active. Listing old
      // expired records must not launch one WeChat query per historic row.
      if (left) this.deadlines.add(item.orderId)
      if (!this.deadlines.has(item.orderId)) continue
      const confirming = this.data.paymentDialog && this.confirmingId === item.orderId
      if (!left && (this.data.loading || (this.data.busy && !confirming))) continue
      wait = Math.min(wait, !left ? 0 : item.countdown ? (left - 1) % 1000 + 1 : left)
    }
    if (!Number.isFinite(wait)) return
    this.tick = setTimeout(() => this.updateTimes(), wait + 5)
  },

  updateTimes() {
    if (!this.visible) return
    const patch = {}
    let expired
    this.data.rows.forEach((item, i) => {
      if (item.status !== 'unpaid' || item.review || !this.deadlines.has(item.orderId)) return
      const row = this.view(item.orderId)
      if (!row) return
      const path = 'rows[' + i + ']'
      if (row.due) {
        patch[path] = displayRow(row)
        if (this.confirmingId === row.orderId) payment.pauseConfirmation(this)
        if (!expired) expired = row.orderId
      } else if (row.countdown !== item.countdown) {
        patch[path + '.countdown'] = row.countdown
        patch[path + '.urgent'] = row.urgent
      }
    })
    if (Object.keys(patch).length) this.setData(patch)
    if (expired && !this.data.busy && !this.data.loading) {
      this.deadlines.delete(expired)
      return this.runAction('sync', expired)
    }
    this.scheduleTick()
  },

  render(anchor) {
    const sorted = [...this.orders.values()].sort(byCreated)
    const group = groups[this.data.tab]
    const rows = sorted.map(row => this.view(row.orderId))
      .filter(row => group === 'all' || row.group === group).map(displayRow)
    let expanded = this.data.expanded
    const focus = this.focusId && rows.some(item => item.orderId === this.focusId)
    if (focus) expanded = this.focusId
    if (!rows.some(item => item.orderId === expanded)) expanded = ''
    if (focus || !this.cursor) this.focusId = null
    const countText = this.cursor && group !== 'all'
      ? '已加载订单中匹配 ' + rows.length + ' 笔'
      : (this.cursor ? '已加载 ' : '共 ') + rows.length + ' 笔订单'
    this.setData({ rows, countText, more: !!this.cursor, expanded }, () => {
      if (!this.visible || !wx.pageScrollTo) return
      if (focus) wx.pageScrollTo({ selector: '#' + expanded, offsetTop: -this.data.navHeight - 60, duration: 0 })
      else if (anchor && rows.some(item => item.orderId === anchor.id)) {
        wx.createSelectorQuery().select('#' + anchor.id).boundingClientRect(rect => {
          if (!rect || !this.visible || Math.abs(rect.top - anchor.top) < 2) return
          wx.pageScrollTo({ scrollTop: Math.max(0, anchor.scroll + rect.top - anchor.top), duration: 0 })
        }).exec()
      }
    })
    this.scheduleTick()
  },

  async captureAnchor() {
    if (!wx.createSelectorQuery || !this.data.rows.length) return
    const edge = this.data.navHeight + 44
    return new Promise(resolve => {
      const query = wx.createSelectorQuery()
      query.selectAll('.order-row').boundingClientRect()
      query.selectViewport().scrollOffset()
      query.exec(([boxes, viewport]) => {
        const box = boxes && boxes.find(rect => rect.bottom > edge)
        resolve(box && viewport && { id: box.id, top: box.top, scroll: viewport.scrollTop })
      })
    })
  },

  async loadList(more = false) {
    if (this.unloaded || this.data.loading || (more && !this.cursor)) return
    this.setData({ loading: more ? '正在加载更多订单' : this.orders.size ? '正在更新订单' : '正在查询订单', error: '' })
    this.retryMore = more
    try {
      const anchor = more ? null : await this.captureAnchor()
      const previous = this.orders
      // Reload the same window on refresh. This also drops remotely hidden
      // orders beyond the first page, including lists over 30 entries.
      const next = more ? new Map(previous) : new Map()
      // An order created on another device can shift the expanded row just
      // past a page boundary. Re-read through it before replacing the list.
      const keep = [previous.get(this.data.expanded), previous.get(anchor && anchor.id)].filter(Boolean)
      let cursor = more ? this.cursor : null
      const known = [...previous.keys()].slice(0, 30)
      const seen = new Set()
      let result, beyondPage
      do {
        const after = cursor
        result = await payment.orders.history(after, known)
        if (this.unloaded) return
        if (!Array.isArray(result.orders)) throw Error('Invalid history')
        if (result.serverNow) this.offset = result.serverNow - Date.now()
        for (const row of result.orders) {
          if (!isOrderId(row.orderId)) continue
          next.set(row.orderId, row)
        }
        for (const id of result.hiddenOrderIds || []) next.delete(id)
        cursor = result.cursor || null
        if (cursor && (!isOrderId(cursor) || cursor === after || seen.has(cursor))) throw Error('Invalid cursor')
        seen.add(cursor)
        const last = next.get(cursor)
        beyondPage = last && keep.some(row => !next.has(row.orderId) && byCreated(last, row) < 0)
      } while (!more && this.visible && cursor && (next.size < previous.size || beyondPage ||
        (this.focusId && !next.has(this.focusId) && seen.size < 2)))
      this.orders = next
      for (const id of this.deadlines) {
        const row = next.get(id)
        if (!row || row.status !== 'unpaid' || row.reviewReason) this.deadlines.delete(id)
      }
      payment.orders.recover(next)
      this.cursor = cursor
      this.cards = result.cards || []
      this.flags = result.capabilities || {}
      this.deviceAllows = !payment.checkoutIssue(result.paymentEnv, result.iosPurchases)
      const watch = this.orderFollowup
      if (watch && doneWatching(watch, next.get(watch.id))) this.orderFollowup = null
      this.render(anchor)
    } catch (_) {
      if (!this.unloaded) this.setData({ error: '暂时无法读取订单，请稍后重试。' })
    } finally {
      if (!this.unloaded) {
        this.setData({ loading: '' })
        this.scheduleTick()
        this.scheduleFollowup()
      }
    }
  },

  onRefresh() {
    if (this.data.busy || this.data.loading) return
    this.setData({ feedback: '' })
    return this.loadList()
  },
  onLoadMore() {
    if (!this.data.busy && !this.data.loading && this.cursor) return this.loadList(true)
  },
  onRetry() { return this.retryMore ? this.onLoadMore() : this.onRefresh() },
  onReachBottom() { if (!this.data.error) return this.onLoadMore() },
  async onPullDownRefresh() {
    try { await this.onRefresh() } finally { if (wx.stopPullDownRefresh) wx.stopPullDownRefresh() }
  },
  onFilter(e) {
    const tab = Number(e.currentTarget.dataset.tab)
    if (!groups[tab] || tab === this.data.tab || this.data.busy || this.data.loading) return
    this.setData({ tab, expanded: '' })
    this.render()
    if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  onToggle(e) {
    const id = targetId(e)
    if (this.data.busy || this.data.loading || !this.orders.has(id)) return
    this.setData({ expanded: this.data.expanded === id ? '' : id })
  },
  onCopy(e) {
    const id = targetId(e)
    if (!this.orders.has(id)) return
    wx.setClipboardData({
      data: id, fail: () => wx.showToast({ title: '请长按订单号复制', icon: 'none' })
    })
  },

  scheduleFollowup() {
    clearTimeout(this.followupTimer)
    const watch = this.orderFollowup
    if (!this.visible || !watch || this.data.busy || this.data.loading) return
    const delay = watch.recheckAt ? Math.max(0, watch.recheckAt - Date.now()) : payment.orderFollowupDelays[watch.step]
    this.followupTimer = setTimeout(() => {
      if (watch !== this.orderFollowup || !this.visible) return
      if (this.data.busy || this.data.loading) return
      // An explicit exit gets one more signed lookup after 30s. It never
      // opens a cashier or inherits the four retries of a paid submission.
      if (watch.recheckAt) this.orderFollowup = null
      else watch.step++
      return this.runAction('sync', watch.id)
    }, delay)
  },

  async confirmChange(row, hide) {
    const choice = await payment.ask(this, {
      title: hide ? '删除订单？' : '确定关闭订单吗？',
      product: titleText(row), amount: row.amount,
      description: hide ? '尾号 ' + row.orderId.slice(-4) +
        '。此订单将从列表移除。后台保留必要的交易记录，不影响会员有效期、退款及后续对账。' :
        row.checking ? '核实未付款后将关闭，已付款订单不受影响。' : '',
      confirm: hide ? '删除订单' : '确定关闭', danger: hide
    })
    if (choice !== 'confirm' || !this.visible) return
    const fresh = this.view(row.orderId)
    return payment.orders.change(row, fresh, hide)
  },

  async runAction(action, id) {
    if (!this.visible || this.data.busy || this.data.loading) return
    const row = this.view(id)
    if (!row || (action === 'resume' && !row.canResume && !row.newOrder) ||
        (action === 'close' && !row.canClose) || (action === 'hide' && !row.canHide)) return
    this.setData({ busy: true, feedback: '' })
    this.confirmingId = id
    try {
      let result
      if (action === 'resume') result = await payment.resumeOrder(this, row)
      else if (action === 'sync') result = await payment.orders.sync(row)
      else result = await this.confirmChange(row, action === 'hide')
      if (!result || this.unloaded) return
      console.log('[我的订单]', JSON.stringify({ action, state: result.state || (result.hidden ? 'hidden' : 'checking') }))
      if (result.serverNow) this.offset = result.serverNow - Date.now()
      if (action === 'hide') {
        if (result.hidden !== true || result.orderId !== id) throw Error('订单信息已更新，请刷新后再试。')
        const rows = this.data.rows
        const index = rows.findIndex(item => item.orderId === id)
        const neighbor = rows[index + 1] || rows[index - 1]
        this.orders.delete(id)
        if (neighbor) this.setData({ expanded: neighbor.orderId })
        this.setData({ feedback: '已删除订单' })
        this.render()
        return
      }
      const replaced = action === 'resume' && result.replacedOrderId === id && isOrderId(result.orderId)
      const target = replaced ? result.orderId : id
      const changed = result.order && result.order.orderId === target
      const recheckAt = !this.flags.independentOrders && changed && (action === 'resume' ? result.recheckAt
        : payment.exitRecheck({ closeRequested: action === 'close', tradeId: row.tradeId }, result))
      if (result.submitted && result.orderId === target && !result.reviewReason &&
          (!result.state || result.state === 'pending')) this.orderFollowup = { id: target, tradeId: result.tradeId, step: 0 }
      else if (recheckAt) this.orderFollowup = { id: target, tradeId: result.order.tradeId, recheckAt }
      const message = result.orderId && result.orderId !== target ? '订单信息已更新，请刷新后再试。' : result.message ||
        (changed && isSettled(result.order) && result.order.state === 'closed' ? '已关闭订单' :
          action === 'close' && result.state === 'pending' ? '正在核对，确认未付款后将关闭。' : '')
      this.setData({ feedback: message })
      if (changed) {
        this.orders.set(target, payment.withSubmission(result.order))
        if (isSettled(result.order)) payment.clearSettled(target, undefined, result.order.tradeId)
        if (this.orderFollowup && this.orderFollowup.id === target && doneWatching(this.orderFollowup, result.order)) {
          this.orderFollowup = null
        }
        this.render()
      }
      if ((!changed || replaced) && this.visible) await this.loadList()
    } catch (error) {
      if (!this.visible) return
      this.setData({ feedback: payment.paymentMessage(error,
        action === 'hide' ? '暂时无法删除订单，请刷新后重试。' : '暂时无法确认订单，请稍后刷新，若已扣款请勿重复支付。') })
      if (action !== 'sync') await this.loadList()
    } finally {
      this.confirmingId = null
      if (!this.unloaded) {
        if (this.orderFollowup && this.orderFollowup.step >= payment.orderFollowupDelays.length) this.orderFollowup = null
        this.setData({ busy: false })
        this.scheduleTick()
        this.scheduleFollowup()
      }
      if (this.latePayment) {
        const late = this.latePayment
        this.latePayment = null
        if (this.onLatePayment(late) === false) {
          payment.syncOrder(late, { ...late, submitted: true }).catch(() => {})
        }
      }
    }
  },

  onResume(e) { return this.runAction('resume', targetId(e)) },
  onCheck(e) {
    const id = targetId(e)
    if (this.data.rows.some(row => row.orderId === id && row.refreshable)) return this.runAction('sync', id)
  },
  onClose(e) { return this.runAction('close', targetId(e)) },
  onDelete(e) { return this.runAction('hide', targetId(e)) },

  onContactError() { wx.showToast({ title: '客服暂不可用，请稍后重试', icon: 'none' }) },
  onShareAppMessage() { return { title: shareTitle, path: '/pages/index/index', ...(shareImage?{imageUrl:shareImage}:{}) } },
  onShareTimeline() { return { title: shareTitle, query: 'from=timeline', ...(shareImage?{imageUrl:shareImage}:{}) } }
}))

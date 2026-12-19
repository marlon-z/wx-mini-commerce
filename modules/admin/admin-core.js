'use strict'

// Reports consume the same per-charge history as fulfillment. A checkout attempt,
// an intent binding and a customer support request are not financial entries.
const DAY = 86400000
const { validOrderId: orderNumber, validTradeId, maxTrades } = require('../../core/order-ids')
const { paymentHistory } = require('../../core/payment-history')
const states = { unpaid: '待付款', verifying: '正在核验', paid: '开通中', success: '已完成',
  closed: '已关闭', expired: '已关闭', refunding: '退款中', refunded: '已退款' }
const channels = { wx: '普通虚拟支付', ios: 'Apple 内购', unknown: '渠道待核实' }
const validUser = id => typeof id === 'string' && /^[\w-]{12,64}$/.test(id)
const refId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value)
const mask = value => !value ? '' : value.length < 10 ? '***' : value.slice(0, 4) + '…' + value.slice(-4)
const goodFee = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000000
const fee = n => goodFee(n) ? n : 0
const time = n => Number.isSafeInteger(n) && n >= 1000000000000 && n < 8640000000000000 ? n : 0
const money = n => '¥' + (n / 100).toFixed(2)
const day = n => new Date(n + 28800000).toISOString().slice(0, 10)
function range(ctx, p = {}, defaultDays = 1, maxDays = 93) {
  const tomorrow = Date.parse(day(ctx.now) + 'T00:00:00+08:00') + DAY
  const to = p.to == null || p.to === '' ? tomorrow : Number(p.to)
  const from = p.from == null || p.from === '' ? to - DAY * defaultDays : Number(p.from)
  if (!time(from) || !time(to) || to > tomorrow || from >= to || to - from > maxDays * DAY) {
    ctx.fail('INVALID_RANGE', '请选择不超过 ' + maxDays + ' 天的日期区间')
  }
  return { from, to }
}
function reason(ctx, p) {
  const text = typeof p.reason === 'string' ? p.reason.trim() : ''
  if (text.length < 2 || text.length > 120 || /[\x00-\x1F]/.test(text)) ctx.fail('REASON_REQUIRED', '请填写 2 至 120 字的处理原因')
  return text.replace(/[A-Za-z0-9_-]{24,}/g, '（编号已隐藏）')
}
function requireRole(ctx, ...roles) {
  if (ctx.role !== 'owner' && !roles.includes(ctx.role)) ctx.fail('FORBIDDEN', '没有此项权限')
}
const belongs = (ctx, order) => !!(order && order.env === 0 && order.appid === ctx.appid && order.openid && orderNumber(order._id))
const maskedRef = key => key ? '档案 ' + key.slice(0, 8).toUpperCase() : '待核实'
const split = (items, count) => Array.from({ length: Math.ceil(items.length / count) }, (_, i) => items.slice(i * count, (i + 1) * count))
async function query(ctx, table, where, count = 50, order = [], fields, tx) {
  let sel = ctx.collection(table, tx).where(where)
  for (const [field, direction] of order) sel = sel.orderBy(field, direction)
  if (fields) sel = sel.field(Object.fromEntries(fields.split(' ').map(k => [k, true])))
  return (await sel.limit(Math.min(100, count)).get()).data || []
}
// Constrained scans report incomplete coverage instead of silently returning zero.
async function batch(ctx, table, filter = {}, fields, cap = 500) {
  const out = []
  while (out.length < cap + 1) {
    const n = Math.min(cap + 1 - out.length, 100)
    const where = out.length ? { ...filter, _id: ctx.db.command.gt(out[out.length - 1]._id) } : filter
    const chunk = await query(ctx, table, where, n, [['_id','asc']], fields)
    if (out.length && chunk.length && chunk[0]._id === out[out.length - 1]._id) ctx.fail('PAGE_FAILED', '读取下一页失败，请重试')
    out.push(...chunk)
    if (chunk.length < n) break
  }
  return { items: out.slice(0, cap), truncated: out.length > cap }
}
const versionOf = (ctx, o) => ctx.key('order', o._id, o.version || 0, o.updatedAt || 0, o.state, o.refundAmount || 0, o.paidCount || 0)
function nextToken(ctx, list, cursor, fingerprint, limit = 20) {
  let start = 0
  if (cursor) {
    const i = list.findIndex(r => ctx.key(fingerprint, r.id) === cursor)
    if (i < 0) ctx.fail('PAGE_CHANGED', '列表已变化，请重新刷新')
    start = i + 1
  }
  const items = list.slice(start, start + limit)
  return { items, total: list.length, cursor: start + items.length < list.length ? ctx.key(fingerprint, items[items.length - 1].id) : '' }
}
const rawPayments = order => paymentHistory(order).charges
const channelOf = value => value === 7 ? 'ios' : value === 0 ? 'wx' : 'unknown'
function tradeIds(o) {
  return [...new Set([...(Array.isArray(o.tradeIds) ? o.tradeIds : []), o.activeTradeId, o.paidTradeId, o.protocol !== 2 && o._id]
    .filter(id => orderNumber(id) || validTradeId(id)))].slice(0, maxTrades)
}
const attemptKey = (ctx, tradeId) => ctx.key('attempt', ctx.appid, 0, tradeId)
function isBound(ctx, o, a) {
  return o && a && a.kind === 'attempt' && a.appid === ctx.appid && a.env === 0 && a.openid === o.openid &&
    a.orderId === o._id && a.productId === o.productId && a.price === o.price && tradeIds(o).includes(a.tradeId) &&
    a._id === attemptKey(ctx, a.tradeId)
}
async function attempts(ctx, orders, onlyPaid = false) {
  const refs = new Map()
  for (const o of orders) {
    if (o.protocol !== 2) continue
    const candidates = onlyPaid ? rawPayments(o).map(x => x.tradeId) : tradeIds(o)
    for (const t of candidates) refs.set(attemptKey(ctx, t), o)
  }
  const map = new Map()
  for (const ids of split([...refs.keys()], 50)) {
    const rows = await query(ctx, 'transactions', { _id: ctx.db.command.in(ids) }, ids.length)
    for (const a of rows) {
      if (isBound(ctx, refs.get(a._id), a)) map.set(a.tradeId, a)
    }
  }
  return map
}
function refundParts(o, p, a, total) {
  const seen = new Set()
  let left = total
  const parts = []
  for (const item of (a.refunds || p.refunds || [])) {
    if (!refId(item.id) || seen.has(item.id) || !fee(item.amount) || item.amount > left) continue
    seen.add(item.id)
    left -= item.amount
    const known = p.refundDates?.find(d => d.id === item.id && d.amount === item.amount)
    parts.push({ id: item.id, amount: item.amount, at: time(item.refundedAt) || time(item.at) || time(known?.at) })
  }
  if (left) parts.push({ id: seen.size ? '' : o.refundId || '', amount: left, at: time(p.refundedAt) || time(a.refundedAt) })
  return parts
}
function receipts(o, byTrade = new Map()) {
  const result = []
  const seen = new Set()
  for (const p of rawPayments(o)) {
    if (!p.platformId || !tradeIds(o).includes(p.tradeId) || !fee(o.price) || seen.has(p.platformId)) continue
    seen.add(p.platformId)
    const a = byTrade.get(p.tradeId) || {}
    const channel = channelOf(a.orderType ?? p.orderType ?? o.orderType)
    const amount = o.price
    const conflict = p.refundAmount > amount || (a.platformId && a.platformId !== p.platformId) ||
      (a.paidFee != null && a.paidFee !== amount)
    const refundAmount = Math.min(amount, fee(p.refundAmount))
    result.push({ tradeId: p.tradeId, platformId: p.platformId, transactionId: a.transactionId || p.transactionId || o.transactionId || '',
      channelId: a.channelId || '', channel, channelName: channels[channel], paidAt: time(p.paidAt) || time(a.paidAt),
      startsAt: time(p.startsAt), amount, refundAmount, refunded: !!p.refunded, pendingRefund: !!p.pendingRefund,
      granted: !!p.granted, needsAck: !!p.needsDeliveryAck, conflict: !!conflict, parts: refundParts(o,p,a,refundAmount) })
  }
  return result
}
function createTradeCore({ cards, fallbackTitle }) {
  function orderView(ctx, o, map) {
    const view = ctx.member?.view
      ? ctx.member.view(o, { openid: o.openid, appid: ctx.appid, now: ctx.now, capabilities: {} })
      : paymentHistory(o)
    const ps = receipts(o, map)
    const channels = [...new Set(ps.map(p => p.channel))]
    const gross = ps.reduce((s,p)=>s+p.amount,0)
    const refundAmount = ps.reduce((s,p)=>s+p.refundAmount,0)
    const anomalies = []
    if (o.reviewReason || ps.some(p => p.conflict) || o.awaitingTradeIds?.length) anomalies.push('review')
    if (view.status === 'paid' || view.status === 'verifying') anomalies.push('payment')
    if (o.pendingRefund || view.status === 'refunding') anomalies.push('refund')
    if (o.needsDeliveryAck || ps.some(p=>p.needsAck)) anomalies.push('ack')
    return {
      id: o._id, user: mask(o.openid), subject: ctx.key(o.openid), card: o.cardId, title: Object.hasOwn(cards,o.cardId) ? cards[o.cardId].title : fallbackTitle,
      createdAt: time(o.createdAt), status: view.status === 'expired' ? 'closed' : view.status,
      statusText: states[view.status] || '待核实', gross, refundAmount, net: gross - refundAmount, price: fee(o.price),
      paidCount: ps.length, paidAt: time(o.paidAt), activeDays: view.activeDays || 0, hidden: !!o.hidden,
      channels, partial: ps.some(p=>p.refundAmount > 0 && p.refundAmount < p.amount), anomalies,
      pending: anomalies.length > 0, version: versionOf(ctx, o)
    }
  }
  return { DAY, cards, states, channels, orderNumber, validUser, mask, maskedRef, refId, goodFee, fee, time, day, range, money,
    reason, requireRole, belongs, split, query, batch, versionOf, nextToken, rawPayments, channelOf, tradeIds, attemptKey,
    isBound, attempts, receipts, orderView }
}
module.exports = { createTradeCore, query, split, day, requireRole }

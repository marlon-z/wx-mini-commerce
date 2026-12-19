const { orderState } = require('./commerce-sdk/index')

const labels = {
  unpaid: '待付款', verifying: '正在核验', closed: '已关闭', expired: '已关闭', paid: '开通中',
  success: '已完成', refunding: '退款中', refunded: '已退款'
}
const reasons = {
  cancelled: '手动关闭', closed: '微信支付订单已关闭', expired: '超出付款时限',
  replaced: '已创建新订单', not_created: '微信未创建支付订单'
}
const {cardNames} = require('./commerce-options')
const amount = cents => Number.isSafeInteger(cents) && cents >= 0 ? '¥' + (cents / 100).toFixed(2) : ''

function orderView(row, now = Date.now(), cards = []) {
  const state = orderState(row, now)
  const { status, partialRefund, review, paidCount, due, checking } = state
  const card = cards.find(item => item.id === row.cardId)
  const title = (card && card.title) || cardNames[row.cardId] || '会员卡'
  const days = row.days
  const duration = Number.isSafeInteger(days) && days > 0
    ? (days === 1 ? '24 小时' : days + ' 天') : ''
  const unpaid = status === 'unpaid'
  const paidAmount = row.paidAmount > 0 && amount(row.paidAmount) || amount(row.price)
  const closeDetail = status === 'expired' ? reasons.expired :
    status === 'closed' && Object.prototype.hasOwnProperty.call(reasons, row.closeReason) ? reasons[row.closeReason] : ''
  let note = ''
  if (row.reviewReason === 'REFUND_FAILED') note = '退款未完成，请联系客服。'
  else if (status === 'refunding') note = '退款正在处理。'
  else if (partialRefund && status === 'success') note = '已部分退款，会员权益保留。'
  else if (row.refundAmount > 0 && row.refundAmount < row.price && !paidCount) {
    note = '部分退款 ' + amount(row.refundAmount) + '，请联系客服核实。'
  } else if (row.reviewReason === 'MULTIPLE_PAYMENTS') note = '可能有多笔扣款，请勿重复支付，请联系客服。'
  else if (review || !status) note = '请联系客服核实，勿重复支付。'
  else if (due) note = '已过付款时限，正在核对结果，请勿重复支付。'
  else if (unpaid && checking) note = '正在核对付款，请勿重复支付。'
  else if (checking && ['success', 'refunded', 'closed', 'expired'].includes(status)) note = '仍有付款结果待核对，请勿重复支付。'
  else if (status === 'verifying') note = '正在确认付款结果，请勿重复支付。'
  else if (status === 'paid') note = '付款已确认，正在开通会员。'
  else if (status === 'refunded') note = '本单已退款，会员权益已更新。'
  else if (status === 'success') note = '会员已开通或续期'
  return {
    ...row, ...state, statusText: labels[status] || '', title, duration,
    amount: paidAmount, unitPrice: amount(row.price), refundText: amount(row.refundAmount), note, closeDetail
  }
}

module.exports = { orderView }

// Private route data stays in the running app. Only the short-lived, one-use token enters URLs.
const api = require('../api')

function go(path, data) {
  if (typeof path !== 'string' || !/^\/admin\/(?:commerce\/index|ops\/index|studio\/[a-z]+|index)(?:\?section=[A-Za-z]+)?$/.test(path)) {
    throw Error('页面地址无效')
  }
  const ticket = data ? api.handoff(data) : ''
  const url = ticket ? path + (path.includes('?') ? '&' : '?') + 'ticket=' + encodeURIComponent(ticket) : path
  wx.navigateTo({ url, fail() {
    if (ticket) api.take(ticket)
    wx.showToast({ title: '未能打开，请先返回上一页', icon: 'none' })
  } })
}

function take(options) {
  if (!options || !options.ticket) return options || {}
  const { ticket, ...rest } = options
  const data = api.take(ticket)
  if (typeof data === 'string') return { ...rest, q: data }
  return data && typeof data === 'object' ? { ...rest, ...data } : rest
}

module.exports = { go, take }

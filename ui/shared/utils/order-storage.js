const { storageScope } = require('./cloud-target')
const { createOrderStorage } = require('./commerce-sdk/index')

// Existing installations may hold a legacy pending ID or a protocol 2 queue.
function orderKey() {
  try {
    const scope = storageScope()
    return scope ? 'member_pending_v1_' + scope : ''
  } catch (_) { return '' }
}

module.exports = createOrderStorage({
  orderKey,
  read: key => wx.getStorageSync(key),
  write: (key, value) => wx.setStorageSync(key, value),
  remove: key => wx.removeStorageSync(key),
  describe: code => code === 'STORAGE_FULL'
    ? '有多笔订单待确认，请先在我的订单中查看。' : '本机无法保存订单，请检查存储空间。'
})

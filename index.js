'use strict'
// Server convenience exports. Mini programs only consume the client distribution.
module.exports = {
  ...require("./modules/runtime/index"),
  admin: require('./modules/admin/index'),
  order: require('./modules/order/index'),
  payment: require('./modules/payment/index'),
  membership: require('./modules/membership/index'),
  cloudbase: require('./adapters/cloudbase/store'),
  wechat: require('./adapters/wechat/xpay-client'),
  notifications: require('./modules/payment/payment-notification')
}

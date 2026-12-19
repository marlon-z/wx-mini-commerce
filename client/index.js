// Statically bundled for the host. The native cashier is a separate, opt-in adapter.
const { createCheckout } = require('./checkout')
const { createOrderStorage } = require('./order-storage')
const { createOrderActions } = require('./order-actions')
const { orderState, doneWatching, isSettled } = require('./order-state')
const checkoutDeadline = require('./checkout-deadline')

module.exports = {
  createCheckout, createOrderStorage, createOrderActions,
  orderState, doneWatching, isSettled, checkoutDeadline
}

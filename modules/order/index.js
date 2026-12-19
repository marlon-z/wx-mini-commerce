'use strict'
module.exports = {
  createAttempts: require('../../core/core-payment-attempts'),
  createCenter: require('../../core/core-order-center'),
  createCatalog: require('./catalog'),
  createCheckout: require('./checkout'),
  createOrderRequests: require('./order-requests')
}

'use strict'
const createOrderRequests=require('./order-requests')

function createOrderActions(options,onCreated) {
  const {handle,sales}=createOrderRequests(options)
  return {
    actions:['createOrder','orderHistory','hideOrder','checkoutExited','syncOrder','closeOrder'],
    strict:['createOrder'],
    direct:['hideOrder','checkoutExited','syncOrder','closeOrder'],
    sales,
    async handle(event,wx) {
      const result=await handle(event,wx)
      if(!result.error && event.action==='createOrder' && onCreated) {
        await onCreated(event,wx,result)
      }
      return result
    }
  }
}

module.exports = {
  createAttempts: require('../../core/core-payment-attempts'),
  createCenter: require('../../core/core-order-center'),
  createCatalog: require('./catalog'),
  createCheckout: require('./checkout'),
  createOrderRequests, createOrderActions
}

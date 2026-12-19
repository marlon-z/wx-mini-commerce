'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
test('each order and payment capability is independently importable without credentials',()=>{
  const {order,payment}=require('..')
  for(const method of ['createAttempts','createCenter','createOrderRequests','createCheckout']){
    assert.equal(typeof order[method],'function',method)
  }
  for(const method of ['createPayment','createLedger','createSync','createReconciliation']){
    assert.equal(typeof payment[method],'function',method)
  }
  assert.equal(typeof require('../modules/payment/payment-notification').normalizeNotification,'function')
  assert.equal(typeof require('../adapters/wechat/xpay-client').createXpayClient,'function')
})
test('a pinned product cannot silently be replaced by a different SKU at the same price',()=>{
  const {createCatalog}=require('../modules/order')
  const card={id:'book',price:680,productId:'book_v1'}
  const catalog=createCatalog({store:{},cards:[card],decorate:()=>({price:1,id:'other',iosEnabled:true})})
  const source={...card,enabled:true,productId:'book_v2'}
  assert.equal(catalog.product(card,source,true,{},'ios').enabled,false)
  assert.equal(catalog.matches(source,{...source,platform:'ios'}),false)
  assert.equal(catalog.verifyQuote(catalog.product(card,source,true,{},'ios')).error,'PAYMENT_UNAVAILABLE')
  const normal=catalog.product(card,{...source,productId:'book_v1',iosEnabled:false},true,{},'android')
  assert.equal(normal.enabled,true)
  assert.equal(normal.id,card.id)
  assert.equal(normal.iosEnabled,false)
  assert.equal(normal.price,680)
})
test('unversioned prices are positive bounded integer fen and cannot default to free',()=>{
  const {createCatalog}=require('../modules/order')
  for(const price of [6.8,0,-1,'680',undefined,1000001,NaN,Infinity]){
    const card={id:'book',price}
    const catalog=createCatalog({store:{},cards:[card]})
    const item=catalog.product(card,{...card,enabled:true,productId:'book_v1'},true,{},'android')
    assert.equal(item.enabled,false)
    assert.equal(catalog.verifyQuote(item).error,'PAYMENT_UNAVAILABLE')
  }
})

'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBookshop, buyout } = require('../examples/buyout')

test('two different non-member products use the standard ledger and only the refunded item is revoked', async () => {
  const shop = createBookshop()
  const travel = await shop.place('atlas')
  assert.deepEqual(shop.shelf(), [])
  await shop.deliver(travel)
  await shop.deliver(travel)
  await assert.rejects(shop.place('atlas'), /ALREADY_OWNED/)
  const music = await shop.place('scores')
  await shop.deliver(music)
  assert.deepEqual(shop.shelf(), ['atlas', 'scores'])
  assert.equal(shop.grants().length, 2)
  assert.equal(shop.grants().some(g => g.days !== undefined), false)
  assert.equal(shop.order(travel).activeDays, 0)
  assert.equal(shop.order(travel).paidCount, 1)
  assert.equal(shop.order(travel).paidAmount, 680)
  await shop.refund(travel, 200)
  assert.equal(shop.order(travel).partialRefund, true)
  assert.deepEqual(shop.shelf(), ['atlas', 'scores'])
  await assert.rejects(shop.place('atlas'), /ALREADY_OWNED/)
  await shop.refund(travel, 680)
  await shop.refund(travel, 680)
  await shop.deliver(travel)
  assert.equal(shop.order(travel).state, 'refunded')
  assert.equal(shop.order(travel).refundAmount, 680)
  assert.equal(shop.order(travel).refundDates.length, 2)
  assert.equal(shop.order(music).state, 'delivered')
  assert.deepEqual(shop.shelf(), ['scores'])
  assert.deepEqual(shop.grants().map(g => g.tradeId), [music.tradeId])
  const replacement = await shop.place('atlas')
  assert.notEqual(replacement.tradeId, travel.tradeId)
})

test('an asset remains usable while an independent paid receipt still covers it', async () => {
  const shop = createBookshop()
  const a = await shop.place('atlas')
  const b = await shop.place('atlas')
  await shop.deliver(a)
  await shop.deliver(b)
  await shop.refund(a, 680)
  assert.deepEqual(shop.shelf(), ['atlas'])
  assert.deepEqual(shop.grants().map(g => g.orderId), [b.orderId])
  await shop.refund(b, 680)
  assert.deepEqual(shop.shelf(), [])
})

test('no client-specified product, amount or access ID can replace an order snapshot', async () => {
  const shop = createBookshop()
  await assert.rejects(shop.place('__proto__'), /UNKNOWN_ITEM/)
  const order = await shop.place('atlas')
  assert.equal(buyout.grant({ row: { ...shop.order(order), cardId: 'scores' } }), null)
  await assert.rejects(shop.deliver({ ...order, amount: 99 }), /PAYMENT_DETAILS_MISMATCH/)
  assert.deepEqual(shop.shelf(), [])
  assert.equal(shop.order(order).state, 'pending')
  await shop.deliver(order)
  assert.deepEqual(shop.shelf(), ['atlas'])
  await assert.rejects(shop.refund(order, 800), /REFUND_DETAILS_MISMATCH/)
  assert.deepEqual(shop.shelf(), ['atlas'])
})

test('only a signed sale reaches checkout, and a failed entitlement projection rolls back the entire transaction', async t => {
  t.mock.method(global, 'fetch', async () => { throw Error('unexpected network') })
  let unavailable = true
  const shop = createBookshop({ ...buyout, recalculate(grants) {
    if (unavailable) throw Error('PROJECTION_FAILED')
    return buyout.recalculate(grants)
  } })
  const ref = await shop.place('atlas')
  assert.deepEqual(shop.activity(), { issued: 1, lookups: 0 })
  await assert.rejects(shop.deliver(ref), /PROJECTION_FAILED/)
  assert.equal(shop.order(ref).state, 'pending')
  assert.deepEqual(shop.shelf(), [])
  unavailable = false
  await shop.deliver(ref)
  assert.equal(shop.order(ref).paidCount, 1)
  assert.deepEqual(shop.shelf(), ['atlas'])
  await assert.rejects(shop.place('atlas'), /ALREADY_OWNED/)
  assert.deepEqual(shop.activity(), { issued: 1, lookups: 2 })
  await shop.refund(ref, 680)
  assert.deepEqual(shop.activity(), { issued: 1, lookups: 4 })
  assert.deepEqual(shop.shelf(), [])
})

test('an async or malformed policy cannot persist a payment with missing benefits', async () => {
  for (const patch of [{ grant: async () => ({}) }, { recalculate: () => [] }, { activeDays: () => NaN }]) {
    const shop = createBookshop({ ...buyout, ...patch })
    const ref = await shop.place('scores')
    await assert.rejects(shop.deliver(ref), /INVALID_GRANT_POLICY/)
    assert.equal(shop.order(ref).state, 'pending')
    assert.deepEqual(shop.grants(), [])
  }
})

test('a retired catalog entry still has a binding for a delayed payment or reversal', () => {
  // Simulates keeping a binding when the offer has already been removed.
  const { makeGrant } = require('../examples/buyout')
  const previous = [{ id:'atlas', productId:'book_atlas_v1' }]
  const grant = makeGrant([...previous, { id:'atlas', productId:'book_atlas_v2' }])
  previous[0].productId = 'modified_after_creation'
  assert.deepEqual(grant({row:{cardId:'atlas', productId:'book_atlas_v1'}}),{item:'atlas'})
  assert.equal(grant({row:{cardId:'other', productId:'book_atlas_v1'}}),null)
})

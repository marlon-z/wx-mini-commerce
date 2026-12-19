'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createTradeAdmin } = require('../modules/admin')
const { format } = require('../admin')
const { createBookshop, buyout } = require('../examples/buyout')

// Exercise the real ledger and the restricted admin detail projection over
// the same snapshot. No finance reservations or manual tasks in this store.
function show(shop, ref, options = {}, role = 'owner') {
  const { actions } = createTradeAdmin({
    cards: { atlas: { title: '图册' }, scores: { title: '乐谱' } },
    financeEnabled: false, reviewEnabled: false, ...options
  })
  const order = shop.order(ref)
  const ctx = {
    key: (...keys) => keys.join('-'), appid: order.appid, role, now: Date.now(), audit() {},
    fail: code => { throw Error(code) },
    db: { command: { and: x => x, or: x => x, in: x => x } },
    collection: () => ({
      where() { return this }, orderBy() { return this }, limit() { return this },
      async get() { return { data: [] } }
    }),
    read: async (name, id) => {
      if (name === 'orders' && id === ref.orderId) return order
      assert.equal(name, 'rights')
      assert.notEqual(role, 'finance')
      return { shelf: shop.shelf(), grants: shop.grants() }
    }
  }
  return actions['orders.detail'].run(ctx, { orderId: ref.orderId })
}

test('support sees actual per-item access across partial, complete and independent refunds', async () => {
  const shop = createBookshop()
  const a = await shop.place('atlas')
  const b = await shop.place('atlas')
  const music = await shop.place('scores')
  const access = async ref => {
    const detail = await show(shop, ref, { accessForOrder: buyout.accessForOrder }, 'support')
    assert.deepEqual(Object.keys(detail.access).sort(), ['active', 'expiresAt', 'permanent'])
    return format.orderDetail(detail).accessText
  }
  assert.equal(await access(a), '无有效权益')
  await shop.deliver(a)
  assert.equal(await access(a), '永久可用')
  assert.equal(await access(music), '无有效权益')
  await shop.refund(a, 200)
  assert.equal(await access(a), '永久可用')
  await shop.deliver(b)
  await shop.refund(a, 680)
  assert.equal(await access(a), '永久可用')
  await shop.refund(b, 680)
  assert.equal(await access(a), '无有效权益')
})

test('finance does not load entitlements or evaluate the product policy', async () => {
  const shop = createBookshop()
  const ref = await shop.place('atlas')
  const detail = await show(shop, ref, { accessForOrder() { assert.fail('unexpected access') } }, 'finance')
  assert.equal(detail.access, null)
  assert.equal(format.orderDetail(detail).accessText, '')
})

test('a missing projection hides access and an invalid projection cannot advertise an entitlement', async () => {
  const shop = createBookshop()
  const ref = await shop.place('atlas')
  const read = accessForOrder => show(shop, ref, { accessForOrder })
  assert.equal((await read(() => null)).access, null)
  assert.deepEqual((await read(() => ({permanent:false, secret:'not public'}))).access,
    { active:false, permanent:false, expiresAt:0 })
  assert.equal((await read(({now}) => ({expiresAt: now}))).access.active, false)
  assert.equal((await read(({now}) => ({expiresAt: now + 1000}))).access.active, true)
  for (const value of [{permanent:'no'}, {expiresAt:Infinity}, {}, true, Promise.resolve({permanent:true})]) {
    await assert.rejects(read(() => value), /INVALID_ACCESS_POLICY/)
  }
})

'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHmac } = require('node:crypto')
const { createXpayClient } = require('../adapters/wechat/xpay-client')

const config = { appId: 'example', secret: 'fixture-secret', appKey: 'fixture-key', env: 0 }
const claim = {
  openid: 'buyer', order_id: 'M20261218-111111-AABBCC-01', refund_order_id: 'R-example_01',
  left_fee: 1200, refund_fee: 400, refund_reason: '3'
}
const accepted = {
  errcode: 0, errmsg: '', refund_order_id: claim.refund_order_id, refund_wx_order_id: 'platform-refund',
  pay_order_id: claim.order_id, pay_wx_order_id: 'platform-sale'
}
const json = data => ({ ok: true, json: async () => data })

function transport(reply) {
  const calls = []
  const client = createXpayClient(async (url, request) => {
    calls.push({ url, request })
    if (url.pathname === '/cgi-bin/stable_token') return json({ access_token: 'fixture-token', expires_in: 7200 })
    return reply()
  })
  return { client, calls }
}

test('refund sends one signed live request with only the allowed fields and returns the accepted IDs', async () => {
  const { client, calls } = transport(() => json(accepted))
  const input = { ...claim, order_type: 0, pay_wx_order_id: accepted.pay_wx_order_id, req_from: '2', biz_meta: 'private' }
  assert.deepEqual(await client.refundOrder(config, input), accepted)
  assert.equal(calls.length, 2)
  const { url, request } = calls[1]
  assert.equal(url.origin + url.pathname, 'https://api.weixin.qq.com/xpay/refund_order')
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(request.body), { ...claim, req_from: '1', biz_meta: '', env: 0 })
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    access_token: 'fixture-token',
    pay_sig: createHmac('sha256', config.appKey).update('/xpay/refund_order&' + request.body).digest('hex')
  })
})

test('invalid input, non-live orders and Apple payments cannot start a refund', async () => {
  const { client, calls } = transport(() => json(accepted))
  for (const patch of [
    { openid: '' }, { order_id: 'short' }, { refund_order_id: 'R001' }, { refund_order_id: 'R'.repeat(33) },
    { refund_order_id: 'R invalid' }, { refund_order_id: claim.order_id }, { refund_fee: 0 }, { refund_fee: -1 },
    { refund_fee: 401.5 }, { refund_fee: '400' }, { refund_fee: 1201 }, { left_fee: Number.MAX_SAFE_INTEGER + 1 },
    { left_fee: '1200' }, { refund_reason: '6' }, { refund_reason: 3 }, { order_type: 7 }, { env: 1 }
  ]) {
    await assert.rejects(client.refundOrder(config, { ...claim, ...patch }), { code: 'REFUND_REJECTED' })
  }
  await assert.rejects(client.refundOrder({ ...config, env: 1 }, claim), { code: 'REFUND_REJECTED' })
  assert.equal(calls.length, 0)
})

test('only explicit refusals can clear a refund reservation', async () => {
  for (const errcode of [268490002, 268490013, 268490016]) {
    const { client, calls } = transport(() => json({ errcode, errmsg: 'private' }))
    await assert.rejects(client.refundOrder(config, claim), { code: 'REFUND_REJECTED', message: 'REFUND_REJECTED', errcode })
    assert.equal(calls.length, 2)
  }
  const tokenFailure = createXpayClient(async () => json({ errcode: 268490002 }))
  await assert.rejects(tokenFailure.refundOrder(config, claim), { code: 'REFUND_UNCERTAIN' })
})

test('pending, duplicate, authorization and transport errors never replay a refund or expose credentials', async () => {
  for (const reply of [
    ...[268490014, 268490004, 268490001, 268490003, 40001, 40014, 42001, -1, '268490002']
      .map(errcode => () => json({ errcode, errmsg: 'private' })),
    () => { throw Error('timeout: private URL') },
    () => ({ ok: false, status: 503 }),
    () => ({ ok: true, json: async () => { throw SyntaxError('private body') } })
  ]) {
    const { client, calls } = transport(reply)
    await assert.rejects(client.refundOrder(config, claim), { code: 'REFUND_UNCERTAIN', message: 'REFUND_UNCERTAIN' })
    assert.equal(calls.length, 2)
  }
})

test('acceptance requires both payment and refund references to match the original transaction', async () => {
  for (const patch of [
    { errcode: undefined }, { errcode: '0' }, { pay_order_id: 'other' }, { refund_order_id: 'other' },
    { pay_wx_order_id: 'other' }, { refund_wx_order_id: '' }, { refund_wx_order_id: accepted.pay_wx_order_id }
  ]) {
    const { client, calls } = transport(() => json({ ...accepted, ...patch }))
    await assert.rejects(client.refundOrder(config, { ...claim, pay_wx_order_id: accepted.pay_wx_order_id }),
      { code: 'REFUND_UNCERTAIN' })
    assert.equal(calls.length, 2)
  }
})

test('a failed refund can be looked up by its original ID, refreshing the query token only', async () => {
  const refund_order_id = 'R'.repeat(32)
  const { client, calls } = transport(() => {
    const call = calls.at(-1)
    if (call.url.pathname === '/xpay/refund_order') return json({ errcode: 42001 })
    return json({ order: { order_id: refund_order_id, env_type: 1, status: 8 } })
  })
  await assert.rejects(client.refundOrder(config, { ...claim, refund_order_id, refund_reason: '0', refund_fee: 1200 }),
    { code: 'REFUND_UNCERTAIN', errcode: 42001 })
  const order = await client.queryOrder(config, { openid: claim.openid, env: 0 }, { order_id: refund_order_id })
  assert.equal(order.order_id, refund_order_id)
  assert.equal(JSON.parse(calls.at(-1).request.body).order_id, refund_order_id)
  assert.deepEqual(calls.map(call => call.url.pathname),
    ['/cgi-bin/stable_token', '/xpay/refund_order', '/cgi-bin/stable_token', '/xpay/query_order'])
})

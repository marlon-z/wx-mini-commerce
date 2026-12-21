'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { instance, options } = require('../examples/standard')
const { wechat: { createXpayClient }, collectionsFor } = require('..')

// Use the real runtime, admin gateway, ledger, callbacks and reports. Only the
// provider is offline. Accepting a request and paying it out are separate steps.
async function purchase({ apple = false, lostResponse = false, refused = false, scope = 'live' } = {}) {
  const setup = options()
  const requests = []
  let appid
  const reply = data => ({ ok: true, json: async () => data })
  const { refundOrder } = createXpayClient(async (url, { body }) => {
    const request = JSON.parse(body)
    if (url.pathname === '/cgi-bin/stable_token') {
      appid = request.appid
      return reply({ access_token: 'offline', expires_in: 7200 })
    }
    if (url.pathname !== '/xpay/refund_order') throw Error('UNEXPECTED_REQUEST')
    const { order_id, refund_order_id, left_fee, refund_fee } = request
    const total = ref.amount - left_fee + refund_fee
    const wxId = 'refund-' + order_id + '-' + total
    requests.push({ appid, request, wxId, total })
    if (lostResponse) throw Error('TIMEOUT')
    if (refused) return reply({ errcode: 268490013 })
    return reply({ errcode: 0, refund_order_id, refund_wx_order_id: wxId,
      pay_order_id: order_id, pay_wx_order_id: 'platform-' + order_id })
  })
  const channel = {
    ...setup.channel, refundOrder,
    async queryOrder(config, order, lookup) {
      // The example provider only indexes refund receipts under the WeChat ID.
      const item = requests.find(x => x.wxId === lookup.wx_order_id || x.request.refund_order_id === lookup.order_id)
      const data = await setup.channel.queryOrder(config, order, item ? { wx_order_id: item.wxId } : lookup)
      if (item) return { ...data, order_id: item.request.refund_order_id }
      return apple ? { ...data, order_type: 7 } : data
    }
  }
  const shop = instance({ ...setup, channel, scope, names: collectionsFor(scope) })
  const { place, app, client, callback, operator, provider, admin } = shop
  const ref = await place()
  const deliver = provider.delivery(ref)
  const notify = async event => assert.equal((await app.payment(event, callback)).ErrCode, 0)
  await notify(deliver)
  const detail = async () => (await admin('orders.detail', { orderId: ref.orderId })).data
  const run = (id, actor = operator) => app.order({ action: 'checkPaymentTask', taskId: id }, actor)
  const settle = item => {
    const event = provider.refund(ref, item.total)
    assert.equal(event.WxRefundId, item.wxId)
    return { ...event, MchRefundId: item.request.refund_order_id }
  }
  async function verify(refunds) {
    const { rights } = await app.member({ action: 'status' }, client)
    assert.equal(rights.active, refunds < ref.amount)
    const { gross, net, refunds: total } = (await admin('finance.lifetime')).data
    assert.deepEqual({ gross, net, total }, { gross: ref.amount, net: ref.amount - refunds, total: refunds })
    const order = await detail()
    assert.equal(order.refundAmount, refunds)
    assert.equal(order.trades[0].payment.refundAmount, refunds)
    return order
  }
  return { ...shop, ref, requests, notify, deliver, settle, run, verify, detail }
}

function payload(order, amount) {
  return { orderId: order.id, version: order.version, tradeId: order.trades[0].tradeId,
    reason: '客户申请退款', refundReason: '3', amount }
}

test('a fresh admin list sees pending refunds before filtering and a verified receipt wins over the open task', async () => {
  const { admin, ref, run, verify, requests, provider, notify, settle } = await purchase()
  const task = await admin('orders.submitRefund', payload(await verify(0), ref.amount))
  assert.ok(task.ok, task.code)
  const list = async (filters = {}) => {
    const response = await admin('orders.list', filters)
    assert.ok(response.ok, response.code)
    assert.ok(!JSON.stringify(response.data).includes(task.data.id))
    return response.data.items.map(row => [row.id, row.status, row.statusText, row.refundAmount, row.net])
  }
  const pending = [[ref.orderId, 'refunding', '退款中', 0, ref.amount]]
  // No prior detail read on this client. Listing a queued command must not dispatch it.
  assert.deepEqual(await list(), pending)
  assert.equal(requests.length, 0)
  assert.equal((await run(task.data.id)).outcome, 'processing')
  const lookups = provider.activity().lookups
  assert.deepEqual(await list(), pending)
  assert.deepEqual(await list({ status: 'refunding' }), pending)
  assert.deepEqual(await list({ status: 'success' }), [])
  assert.deepEqual(await list({ q: ref.orderId }), pending)
  assert.deepEqual(await list({ q: ref.tradeId, status: 'refunding' }), pending)
  assert.deepEqual(await list({ q: ref.orderId, status: 'success' }), [])
  const detail = await verify(0)
  assert.equal(detail.status, 'refunding')
  assert.equal(detail.statusText, '退款中')
  assert.equal(detail.trades[0].refundTaskId, task.data.id)
  assert.equal(provider.activity().lookups, lookups)
  // A callback can book the money before the background task marks itself complete.
  await notify(settle(requests[0]))
  const settled = [[ref.orderId, 'refunded', '已退款', ref.amount, 0]]
  assert.deepEqual(await list({ status: 'refunding' }), [])
  assert.deepEqual(await list({ status: 'refunded' }), settled)
  assert.deepEqual(await list({ q: ref.tradeId }), settled)
  assert.equal((await verify(ref.amount)).status, 'refunded')
  assert.equal(requests.length, 1)
})

test('owner refunds a single transaction in two parts, with one payout per task and one posting per receipt', async () => {
  const { ref, requests, run, client, verify, notify, deliver, admin, settle, provider, app, callback } = await purchase()
  const refundIds = new Set()
  for (const [before, amount] of [[0, 400], [400, 800]]) {
    const order = await verify(before)
    const trade = order.trades[0]
    assert.equal(trade.tradeId, ref.tradeId)
    assert.equal(trade.canSubmitRefund, true)
    assert.equal(trade.maxRefund, ref.amount - before)
    const input = payload(order, amount)
    const id = 'refund-request-' + amount
    const submit = () => admin('orders.submitRefund', input, id)
    const queued = await submit()
    assert.equal(queued.ok, true, queued.code)
    assert.equal(queued.data.queued, true)
    const taskId = queued.data.id
    assert.ok(taskId)
    assert.deepEqual(await submit(), queued)
    assert.equal((await admin('orders.submitRefund', { ...input, amount: 1 }, id)).code, 'CONFLICT')
    const pending = (await verify(before)).trades[0]
    assert.equal(pending.refundTaskId, taskId)
    assert.equal(pending.refundState, 'queued')
    assert.equal(pending.canSubmitRefund, false)
    assert.equal((await admin('orders.submitRefund', input)).ok, false)
    assert.equal((await run(taskId, client)).error, 'DENIED')
    assert.equal(requests.length, refundIds.size)
    const checks = provider.activity().lookups
    await Promise.all([run(taskId), run(taskId)])
    assert.ok(provider.activity().lookups > checks, 'recheck the charge before submitting')
    assert.equal(requests.length, refundIds.size + 1)
    const sent = requests.at(-1)
    assert.equal(sent.appid, client.APPID)
    const r = sent.request
    assert.equal(r.openid, client.OPENID)
    assert.equal(r.order_id, ref.tradeId)
    assert.equal(r.left_fee, ref.amount - before)
    assert.equal(r.refund_fee, amount)
    assert.equal(r.refund_reason, '3')
    assert.ok(r.refund_order_id && !refundIds.has(r.refund_order_id))
    refundIds.add(r.refund_order_id)
    // A notification before the signed query can confirm the refund is insufficient.
    const early = { Event: 'xpay_refund_notify', OpenId: client.OPENID, Env: 0, MchOrderId: ref.tradeId,
      WxOrderId: trade.payment.platformId, MchRefundId: r.refund_order_id, WxRefundId: sent.wxId,
      RetCode: 0, RefundFee: amount, RefundSuccTimestamp: Math.floor(Date.now() / 1000) }
    assert.equal((await app.payment(early, callback)).ErrCode, -1)
    const processing = (await verify(before)).trades[0]
    assert.equal(processing.canSubmitRefund, false)
    assert.equal(processing.refundState, 'processing')
    const event = settle(sent)
    await notify(event)
    await notify(event)
    // Booked partial refunds should not stay pending while the task catches up.
    assert.equal((await verify(before+amount)).status,before+amount===ref.amount?'refunded':'success')
    assert.deepEqual((await admin('orders.list',{status:'refunding'})).data.items,[])
    await run(taskId)
    assert.deepEqual(await submit(), queued)
    assert.equal(requests.length, refundIds.size)
    const finished = await verify(before + amount)
    assert.equal(finished.trades[0].payment.parts.length, refundIds.size)
    const report = (await admin('finance.report')).data
    assert.equal(report.returns, refundIds.size)
    assert.equal(report.refunds, before + amount)
    assert.equal(report.net, ref.amount - before - amount)
  }
  await notify(deliver)
  const closed = await verify(ref.amount)
  assert.equal(closed.trades[0].canSubmitRefund, false)
  assert.equal((await admin('orders.submitRefund', payload(closed, 1))).ok, false)
  assert.equal(requests.length, 2)
})

test('a refund made independently on WeChat before the task starts prevents a second payout', async () => {
  const { admin, ref, run, requests, verify, provider, notify } = await purchase()
  const queued = await admin('orders.submitRefund', payload(await verify(0), 400))
  assert.equal(queued.ok, true, queued.code)
  // Even though the remaining balance still covers the request, the snapshot
  // has changed and only a fresh confirmation may authorize a second request.
  const external = provider.refund(ref, 400)
  const lookups = provider.activity().lookups
  await run(queued.data.id)
  assert.ok(provider.activity().lookups > lookups)
  assert.equal(requests.length, 0)
  await notify(external)
  await run(queued.data.id)
  const refreshed = await verify(400)
  assert.equal(refreshed.trades[0].payment.parts.length, 1)
  assert.equal(requests.length, 0)
})

test('an unfamiliar pending refund ID blocks dispatch even if the platform balance has not changed', async t => {
  const { admin, ref, run, verify, requests, provider, notify } = await purchase()
  const confirmed = provider.refund(ref, 400)
  await notify(confirmed)
  const order = await verify(400)
  const task = await admin('orders.submitRefund', payload(order, 400))
  assert.equal(task.ok, true, task.code)
  // A second refund started elsewhere. WeChat lists the extra receipt but has
  // not yet reduced left_fee, so a balance check alone would allow a duplicate.
  const query = provider.channel.queryOrder
  let snapshot
  t.mock.method(provider.channel, 'queryOrder', async (config, row, lookup) => {
    const data = await query(config, row, lookup)
    if (data.order_id === ref.tradeId) {
      data.refund_info.refund_order.push('external-pending-refund')
      snapshot = data
    }
    return data
  })
  await run(task.data.id)
  assert.equal(snapshot.left_fee, order.trades[0].maxRefund)
  assert.deepEqual(snapshot.refund_info.refund_order, [confirmed.WxRefundId, 'external-pending-refund'])
  assert.equal(requests.length, 0)
  await verify(400)
})

test('four earlier refunds waiting for their retry window do not block a newly confirmed refund', async () => {
  const { admin, verify, client, app, db, requests, ref } = await purchase()
  const task = await admin('orders.submitRefund', payload(await verify(0), 400))
  assert.equal(task.ok, true, task.code)
  const tasks = db.data.get('live_commerce_tasks')
  const now = Date.now()
  for (let i = 0; i < 4; i++) {
    tasks.set('paused-refund-' + i, { kind: 'refund', status: 'queued', createdAt: now - 90000,
      nextCheckAt: now + 3600000, dispatchedAt: now - 89000, leaseUntil: 0 })
  }
  await app.payment({ Type: 'Timer', TriggerName: 'reconcile' }, {},
    { environment: { TCB_ENV: client.ENV, TRIGGER_SRC: 'timer' } })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].request.order_id, ref.tradeId)
  assert.equal((await verify(0)).trades[0].refundState, 'processing')
})

test('an old refund registration blocks payment until it is released and cannot itself send money', async () => {
  const { admin, requests, verify, run } = await purchase()
  const input = payload(await verify(0), 300)
  const record = await admin('orders.refund', input)
  assert.equal(record.data.registered, true)
  assert.equal((await run(record.data.id)).error, 'INVALID_TASK')
  assert.equal((await verify(0)).trades[0].canSubmitRefund, false)
  assert.equal((await admin('orders.submitRefund', input)).code, 'ALREADY_RESERVED')
  const release = await admin('orders.release', { ...input, recordId: record.data.id })
  assert.equal(release.data.released, true)
  assert.equal((await verify(0)).trades[0].canSubmitRefund, true)
  assert.equal(requests.length, 0)
})

test('the dev scope and payments past the refund window never submit a refund', async t => {
  const dev = await purchase({ scope: 'dev' })
  const demo = await dev.verify(0)
  assert.equal(demo.trades[0].canSubmitRefund, false)
  assert.equal((await dev.admin('orders.submitRefund', payload(demo, 100))).ok, false)
  assert.equal(dev.requests.length, 0)
  const live = await purchase()
  const later = Date.now() + 366 * 86400000
  t.mock.method(Date, 'now', () => later)
  const old = await live.detail()
  assert.equal(old.trades[0].canSubmitRefund, false)
  assert.equal((await live.admin('orders.submitRefund', payload(old, 100))).ok, false)
  assert.equal(live.requests.length, 0)
})

test('a definite platform refusal never changes rights or finances, and replay does not send again', async () => {
  const { admin, ref, run, requests, verify } = await purchase({ refused: true })
  const queued = await admin('orders.submitRefund', payload(await verify(0), ref.amount))
  assert.equal(queued.ok, true, queued.code)
  await run(queued.data.id)
  await run(queued.data.id)
  assert.equal(requests.length, 1)
  const order = await verify(0)
  assert.equal(order.status, 'success')
  assert.deepEqual((await admin('orders.list', { status: 'refunding' })).data.items, [])
  const completed = (await admin('orders.list', { status: 'success' })).data.items
  assert.deepEqual(completed.map(row => [row.id, row.statusText]), [[ref.orderId, '已完成']])
  assert.equal(order.trades[0].canSubmitRefund, true)
  assert.equal(order.trades[0].maxRefund, ref.amount)
})

test('a lost submission response and a missed refund callback are recovered by the original order timer', async () => {
  const { admin, ref, run, requests, verify, settle, db, app, client } = await purchase({ lostResponse: true })
  const input = payload(await verify(0), ref.amount)
  const queued = await admin('orders.submitRefund', input)
  assert.equal(queued.ok, true, queued.code)
  await run(queued.data.id)
  assert.equal(requests.length, 1)
  assert.equal((await verify(0)).trades[0].canSubmitRefund, false)
  assert.equal((await admin('orders.submitRefund', input)).ok, false)
  settle(requests[0]) // Platform settled the payment, but no callback reached the server.
  const row = db.data.get('live_commerce_orders').get(ref.orderId)
  assert.ok(row.nextCheckAt > 0)
  row.nextCheckAt = Date.now() - 1
  const timer = await app.payment({ Type: 'Timer', TriggerName: 'reconcile' }, {},
    { environment: { TCB_ENV: client.ENV, TRIGGER_SRC: 'timer' } })
  assert.equal(timer.checked, 1)
  assert.equal(timer.failed, 0)
  await verify(ref.amount)
  await run(queued.data.id)
  assert.equal(requests.length, 1)
})

test('checking only the refund task settles a missed partial callback on the actual provider date', async t => {
  let now = Date.UTC(2026, 11, 21, 15, 59, 0)
  t.mock.method(Date, 'now', () => now)
  const { admin, verify, run, requests, settle, provider, notify } = await purchase()
  const task = await admin('orders.submitRefund', payload(await verify(0), 400))
  const id = task.data.id
  assert.equal((await run(id)).outcome, 'processing')
  now += 90000 // UTC+8 midnight has passed since purchase.
  const receipt = settle(requests[0])
  const timestamp = now
  now += 86400000 // Query one day later. No timer or refund callback ran.
  const previous = provider.activity().lookups
  const result = await run(id)
  assert.equal(result.status, 'completed')
  assert.equal(result.outcome, 'partial')
  assert.ok(provider.activity().lookups >= previous + 2)
  const trade = (await verify(400)).trades[0]
  assert.equal(trade.refundState, 'completed')
  assert.equal(trade.maxRefund, 800)
  assert.equal(trade.canSubmitRefund, true)
  assert.deepEqual(trade.payment.parts, [{ id: receipt.WxRefundId, amount: 400, at: timestamp }])
  const report = (await admin('finance.report')).data
  assert.equal(report.byDay.find(row => row.label === '2026-12-22').refunds, 400)
  assert.equal(report.returns, 1)
  await notify(receipt) // A late callback cannot post a second refund.
  assert.equal((await verify(400)).trades[0].payment.parts.length, 1)
  assert.equal(requests.length, 1)
})

test('an abandoned confirmation that never reached dispatch expires without moving funds', async t => {
  const { admin, ref, verify, run, requests } = await purchase()
  const task = await admin('orders.submitRefund', payload(await verify(0), ref.amount))
  const later = Date.now() + 6 * 60000
  t.mock.method(Date, 'now', () => later)
  assert.equal((await run(task.data.id)).status, 'failed')
  assert.equal((await verify(0)).trades[0].canSubmitRefund, true)
  assert.equal(requests.length, 0)
})

test('interruption after dispatch recovers by the original merchant refund ID without another payout', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { admin, ref, verify, run, requests, db, settle } = await purchase()
  const task = await admin('orders.submitRefund', payload(await verify(0), ref.amount))
  const id = task.data.id
  const transaction = db.runTransaction
  let interrupted = false
  t.mock.method(db, 'runTransaction', fn => {
    if (requests.length && !interrupted) {
      interrupted = true
      return Promise.reject(Error('INTERRUPTED_AFTER_DISPATCH'))
    }
    return transaction(fn)
  })
  assert.equal((await run(id)).error, 'UNAVAILABLE')
  assert.ok(interrupted)
  assert.equal(requests.length, 1)
  assert.equal((await run(id)).status, 'queued')
  assert.equal((await verify(0)).trades[0].canSubmitRefund, false)
  now += 3600000 // Past the worker lease and the original five-minute confirmation.
  const outcome = await run(id)
  assert.equal(outcome.outcome, 'uncertain')
  assert.equal(requests.length, 1)
  settle(requests[0])
  assert.equal((await run(id)).outcome, 'refunded')
  await verify(ref.amount)
  assert.equal(requests.length, 1)
})

test('refund submission rejects read-only staff, Apple payments, invalid amounts and stale snapshots', async () => {
  const { app, client, admin, requests, verify, ref } = await purchase()
  const order = await verify(0)
  const input = payload(order, ref.amount)
  await app.member({ action: 'identity' }, client)
  const grant = { openid: client.OPENID, role: 'finance', name: '财务', expiresAt: 0, enabled: true, reason: '仅查询交易' }
  const preview = await admin('staff.preview', grant)
  assert.equal((await admin('staff.assign', { ...grant, token: preview.data.token })).ok, true)
  const read = await app.admin({ action: 'orders.detail', requestId: 'finance-read-detail', payload: input }, client)
  assert.equal(read.ok, true)
  assert.ok(!read.data.trades[0].canSubmitRefund)
  const denied = await app.admin({ action: 'orders.submitRefund', requestId: 'finance-submit-refund', payload: input }, client)
  assert.equal(denied.code, 'DENIED')
  for (const bad of [{ version: 'old' }, { tradeId: order.id }, { amount: 0 }, { amount: 1.5 },
    { amount: ref.amount + 1 }, { refundReason: '6' }]) {
    assert.equal((await admin('orders.submitRefund', { ...input, ...bad })).ok, false)
  }
  assert.equal((await verify(0)).trades[0].canSubmitRefund, true)
  assert.equal(requests.length, 0)
  const apple = await purchase({ apple: true })
  const ios = await apple.verify(0)
  assert.equal(ios.trades[0].payment.channel, 'ios')
  assert.equal(ios.trades[0].canSubmitRefund, false)
  assert.equal((await apple.admin('orders.submitRefund', payload(ios, ios.gross))).ok, false)
  assert.equal(apple.requests.length, 0)
})

test('buyers read only their own refund progress on a fresh history or sync, without private task identifiers',async()=>{
  const {app,client,admin,requests,verify,ref,run,notify,settle}=await purchase()
  const cmd={action:'orderHistory',orderProtocol:2,numberedTrades:true}
  const history=async (who=client)=>(await app.order(cmd,who)).orders
  assert.equal((await history())[0].status,'success')
  const task=await admin('orders.submitRefund',payload(await verify(0),ref.amount))
  assert.ok(task.ok)
  const pending=row=>{
    assert.equal(row.status,'refunding')
    assert.equal(row.refundTradeId,ref.tradeId)
    assert.equal(row.pendingRefund,true)
    assert.equal(row.canHide,false)
    assert.equal(row.refundAmount,0)
    assert.ok(!JSON.stringify(row).includes(task.data.id))
  }
  pending((await history())[0])
  assert.equal(requests.length,0)
  assert.deepEqual(await history({...client,OPENID:'unrelated-buyer-id'}),[])
  await run(task.data.id)
  pending((await history())[0])
  const refreshed=await app.order({action:'syncOrder',orderProtocol:2,orderId:ref.orderId,tradeId:ref.tradeId},client)
  pending(refreshed.order)
  await notify(settle(requests[0]))
  assert.equal((await history())[0].status,'refunded')
  assert.equal(requests.length,1)
})

test('progress is scoped to a valid command and paid trade, including multi-payment and partial receipt races',async()=>{
  const {candidates,match,progress}=require('../core/refund-progress')
  const ctx={key:(...args)=>args.join(':'),scope:'live',appid:'mini-program'}
  const order={_id:'order',protocol:2,state:'delivered',env:0,appid:ctx.appid,tradeIds:['t1','t2'],price:300,
    payments:[{platformId:'a',tradeId:'t1',refunded:true},{platformId:'b',tradeId:'t2',refundAmount:50}]}
  const refs=candidates(ctx,[order])
  assert.equal(refs.size,1)
  const command={_id:refs.keys().next().value,kind:'refundCommand',appid:ctx.appid,scope:ctx.scope,
    active:true,state:'uncertain',tradeId:'t2',orderId:'order',amount:50,refundWxId:'r2'}
  const lookup=patch=>match(ctx,refs,[{...command,...patch}]).get('order')
  assert.equal(lookup({}),'t2')
  for(const patch of [{appid:'other'},{scope:'dev'},{kind:'refundCase'},{active:false},{state:'failed'},
    {state:'completed'},{tradeId:'t1'},{orderId:'other'},{_id:'incorrect'}])assert.equal(lookup(patch),undefined)
  order.payments[1].refundDates=[{id:'r1',amount:50}]
  assert.equal(lookup({}),'t2')
  order.payments[1].refundDates.push({id:'r2',amount:50})
  assert.equal(lookup({}),undefined)
  const skip=()=>assert.fail('no ledger reads for irrelevant orders')
  await progress(ctx,[{...order,state:'refunded'},{...order,state:'pending'},{...order,protocol:1}],skip)
  await progress({...ctx,scope:'dev'},[order],skip)
})

test('a display read outage does not replay a successful payment or mislabel a refund as completed',async()=>{
  const wrap=require('../modules/order/buyer-refunds')
  let reads=0,calls=0
  const order={orderId:'owned',protocol:2,status:'success',state:'delivered'}
  const actions={async handle(){calls++;return {state:'delivered',verified:true,order,orders:[order]}}}
  const store={db:{collection(){reads++;throw Error('offline')}},names:{orders:'orders'}}
  const wrapped=wrap(actions,store,{scope:'live',appid:'app'})
  const wx={OPENID:'owner',APPID:'app'},event={action:'syncOrder',orderProtocol:2}
  const paid=await wrapped.handle({...event,submitted:true},wx)
  assert.equal(paid.order.status,'success')
  assert.equal(reads,0)
  const res=await wrapped.handle(event,wx)
  assert.equal(res.state,'delivered')
  assert.equal(res.verified,true)
  assert.equal(res.order,undefined)
  assert.equal(calls,2)
  await assert.rejects(wrapped.handle({...event,action:'orderHistory'},wx),/offline/)
})

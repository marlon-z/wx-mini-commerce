'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')

const base = '../modules/payment/'
const now = Date.parse('2026-12-17T00:00:00Z')

test('cumulative refund decisions use receipt IDs, preserve known dates and ignore stale amounts', () => {
  const { resolveRefund } = require(base+'payment-refund')
  const receipt = (id, amount, extra) => ({wx_order_id:id,refund_fee:amount,...extra})
  const first = receipt('first',400,{refundedAt:now-10})
  const next = receipt('second',800)
  const input = { price:1200, entry:{paidAt:now-1000,refundAmount:0}, prior:[],
    payment:{status:5,left_fee:800}, refunds:[first,first], now }
  const copy = structuredClone(input)
  const partial = resolveRefund(input)
  assert.equal(partial.entry.refundAmount,400)
  assert.equal(partial.entry.refunded,false)
  assert.equal(partial.entry.pendingRefund,false)
  assert.deepEqual(partial.evidence.refunds,[{id:'first',amount:400,refundedAt:now-10}])
  assert.deepEqual(input,copy)
  const saved = {...input,entry:{...input.entry,...partial.entry},prior:partial.evidence.refunds}
  assert.equal(resolveRefund(saved).unchanged,true)
  assert.equal(resolveRefund({...saved,payment:{status:5,left_fee:900}}).unchanged,true)
  const full = {...saved,payment:{status:5,left_fee:0}}
  const waiting = resolveRefund(full)
  assert.equal(waiting.entry.pendingRefund,true)
  assert.equal(waiting.entry.refunded,false)
  assert.equal(waiting.entry.refundAmount,400)
  const cleared = resolveRefund({...full,refunds:[next,first]})
  assert.equal(cleared.entry.refundAmount,1200)
  assert.equal(cleared.entry.refunded,true)
  assert.deepEqual(cleared.entry.refundDates,[{id:'first',at:now-10,amount:400}])
  assert.throws(()=>resolveRefund({...full,refunds:[receipt('first',500)]}),/REFUND_DETAILS_MISMATCH/)
  assert.equal(resolveRefund({...full,refunds:[receipt('second',801)]}).conflict,true)
  assert.throws(()=>resolveRefund({...full,refunds:[receipt('invalid',-1)]}),/REFUND_DETAILS_MISMATCH/)
})

test('grant changes affect one payment only, including when a delayed refund arrives', () => {
  const { decideDelivery } = require(base+'payment-delivery')
  const entry = {paidAt:now-2000,tradeId:'trade-2',granted:false}
  const rights = {grants:[{orderId:'order',tradeId:'trade-1',days:30,paidAt:now-5000}]}
  const input = {entry,rights,id:'order',row:{days:30},now}
  const first=decideDelivery(input)
  assert.equal(first.grants.length,2)
  assert.equal(first.entry.needsDeliveryAck,true)
  assert.equal(first.entry.startsAt,now)
  assert.equal(rights.grants.length,1)
  assert.equal(entry.granted,false)
  const stored={...input,rights:{grants:first.grants}}
  assert.equal(decideDelivery(stored).conflict,true)
  const refunded=decideDelivery({...stored,entry:{...entry,...first.entry,refunded:true}})
  assert.equal(refunded.entry.granted,false)
  assert.deepEqual(refunded.grants,rights.grants)
  assert.equal(decideDelivery({...input,rights:{permanent:true}}).conflict,true)
})

test('two hosts using one XPay adapter do not exchange tokens or session credentials',async()=>{
  const { createXpayClient }=require('../adapters/wechat/xpay-client')
  const tokens=[]
  const client=createXpayClient(async (url,request)=>{
    const body=JSON.parse(request.body)
    const result=value=>({ok:true,json:async()=>value})
    if(url.pathname==='/cgi-bin/stable_token'){
      tokens.push(body.appid)
      return result({access_token:'access-'+body.appid,expires_in:7200})
    }
    assert.equal(url.pathname,'/xpay/query_order')
    assert.equal(url.searchParams.get('access_token'),'access-'+body.openid)
    return result({order:{env_type:1,openid:body.openid}})
  })
  const query=appId=>client.queryOrder({appId,appKey:'fixture',secret:'private-'+appId,env:0},
    {openid:appId,env:0},{order_id:'test'})
  await Promise.all([query('one'),query('one'),query('two')])
  assert.deepEqual(tokens.sort(),['one','two'])
})

test('a conflicting product or price in a historical signed result cannot create a first grant',async t=>{
  t.mock.method(Date,'now',()=>now)
  const { createLegacyLedger }=require(base+'legacy-ledger')
  const order={openid:'legacy',cardId:'weekly',productId:'weekly-v1',price:350,days:7,
    createdAt:now-1000,state:'pending',env:0}
  const writes=[]
  const store={db:{runTransaction:fn=>fn({})},doc:(_,name)=>({name,update:x=>writes.push(x),set:x=>writes.push(x)}),
    key:x=>x,read:async ref=>ref.name==='orders'?order:null,recalculate:()=>({})}
  const ledger=createLegacyLedger({store,schedule:()=>({}),checkout:{hasRefundEvidence:()=>false}})
  const paid={status:2,wx_order_id:'platform',paid_fee:350,paid_time:now/1000}
  for(const extra of [{biz_meta:JSON.stringify({attach:'year'})},{order_fee:100}]){
    await assert.rejects(ledger.commitOrder('legacy',{...paid,...extra},{delivery:true}),/PAYMENT_DETAILS_MISMATCH/)
    assert.equal(writes.length,0)
  }
  // Old signed results do not always carry optional product metadata.
  assert.equal((await ledger.commitOrder('legacy',paid,{delivery:true})).state,'delivered')
})

test('unknown notification source cannot masquerade as an unbundled SDK fixture in a live invocation',()=>{
  const { normalizeNotification }=require(base+'payment-notification')
  const event={Event:'xpay_refund_notify',OpenId:'buyer',MchOrderId:'trade',RefundFee:'400',RetCode:'0'}
  const valid=id=>id==='trade'
  assert.equal(normalizeNotification(event,{},'app',valid).invalid,true)
  const parsed=normalizeNotification(event,{SOURCE:'wx_unknown',sender:'buyer'},'app',valid)
  assert.equal(parsed.refund,true)
  assert.equal(parsed.payload.RefundFee,400)
  assert.equal(parsed.payload.RetCode,0)
  assert.equal(event.RefundFee,'400')
  assert.equal(normalizeNotification({...event,Env:null},{SOURCE:'wx_paycallback'},'app',valid).invalid,true)
})

test('only a plausible platform success timestamp may date a refund',()=>{
  const {successTime,datedReceipts}=require(base+'payment-refund')
  const at=now-2000, paidAt=now-5000
  const event={RetCode:0,RefundSuccTimestamp:String(at/1000)}
  assert.equal(successTime(event,paidAt,now),at)
  for(const patch of [{RetCode:1},{RefundStartTimestamp:now/1000}, {RefundStartTimestamp:'wrong'},
    ...[0,'',null,true,undefined,'12xx',now,(paidAt-1000)/1000,now/1000+1].map(RefundSuccTimestamp=>({RefundSuccTimestamp}))]){
    assert.equal(successTime({...event,...patch},paidAt,now),0)
  }
  const record={wx_order_id:'same',refund_fee:400,refundedAt:at}
  assert.equal(datedReceipts([{id:'same',amount:300}],record,paidAt,400,now),null)
  assert.equal(datedReceipts([{id:'second',amount:100}],record,paidAt,400,now),null)
  assert.equal(datedReceipts([{id:'same',amount:400,refundedAt:paidAt}],record,paidAt,400,now),null)
})

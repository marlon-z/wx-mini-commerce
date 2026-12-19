'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createRefundVerifier}=require('../modules/payment/verified-refunds')
const {normalizeNotification}=require('../modules/payment/payment-notification')
const {resolveRefund}=require('../modules/payment/payment-refund')
const now=Date.UTC(2026,10,10,1)
const paidAt=now-9000
const id='M20261110-085951-XZ4B2K', trade=id+'-02'
const order={_id:id,openid:'buyer',appid:'tenant',env:0,protocol:2,cardId:'bundle',price:300}
const attempt={platformId:'paid-ref',paidAt,orderType:7,refunds:[]}
function setup({linked=true,status=8,origin='paid-ref'}={}) {
  const p={order_id:trade,wx_order_id:'paid-ref',env_type:1,order_type:7,status:5,
    paid_fee:300,left_fee:0,paid_time:paidAt/1000,refund_info:{refund_order:['refund-ref']}}
  const receipt={order_id:'r-merchant',wx_order_id:'refund-ref',env_type:1,order_type:8,status,refund_fee:300}
  if(linked)receipt.refund_info={pay_order:origin,mch_pay_order:trade}
  const raw={MsgType:'event',Event:'xpay_refund_notify',OpenId:'buyer',MchOrderId:trade,
    WxOrderId:'paid-ref',MchRefundId:'r-merchant',WxRefundId:'refund-ref',RetCode:'0',
    RefundFee:'300',RefundSuccTimestamp:now/1000,Attach:'bundle',WxTransactionId:'optional-channel'}
  const n=normalizeNotification(raw,{SOURCE:'wx_paycallback',APPID:'tenant'},'tenant',t=>t===trade)
  const effects=[]
  const verifier=createRefundVerifier({
    configuration:()=>({appId:'tenant',env:0}),
    receiptOrder:async (uid,t)=>uid==='buyer'&&t===trade?{order,attempt}:{},
    queryOrder:async (cfg,row,query)=>{
      if(query.wx_order_id==='refund-ref')return receipt
      assert.equal(query.order_id,trade)
      return p
    },
    ledger:{async settle(row,key,ref,payment,{refunds}){
      assert.equal(key,id); assert.equal(ref,trade)
      const change=resolveRefund({price:row.price,entry:{paidAt,refundAmount:0},payment,refunds,now})
      effects.push(change)
      return {state:'refunded',refundConfirmed:change.entry.refunded}
    }},
    legacy:{}
  })
  return {effects, verifier,p,notify:()=>verifier.syncRefundEvent('buyer',n.payload)}
}
test('Apple type 8 refund with a verified second attempt links to its original charge',async t=>{
  t.mock.method(Date,'now',()=>now)
  const f=setup()
  assert.deepEqual(await f.notify(),{acknowledged:true,state:'refunded'})
  assert.equal(f.effects.length,1)
  assert.equal(f.effects[0].entry.refundAmount,300)
  assert.deepEqual(f.effects[0].entry.refundDates,[{id:'refund-ref',amount:300,at:now}])
})
test('Apple incomplete or conflicting receipt retains access and requests a recheck',async()=>{
  for(const options of [{linked:false},{origin:'other-payment'}]) {
    const f=setup(options)
    await assert.rejects(f.notify(),/REFUND_DETAILS_MISMATCH/)
    assert.equal(f.effects.length,0)
    assert.deepEqual(await f.verifier.refundReceipts({},order,f.p,attempt),[])
  }
  const f=setup({status:5})
  assert.equal((await f.notify()).acknowledged,false)
  assert.deepEqual(f.effects,[])
})

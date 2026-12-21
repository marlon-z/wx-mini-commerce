'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createRefundCommands}=require('../modules/payment/refund-commands')

function receipt() {
  const task={appid:'shop',orderId:'order-123',tradeId:'trade-123',platformId:'platform-123',openid:'buyer',
    productId:'card',refundOrderId:'refund-123',amount:800,before:400,price:1200}
  const order={...task,_id:task.orderId,env:0}
  const data={order_type:1,env_type:1,status:8,order_id:task.refundOrderId,wx_order_id:'wx-refund-123',
    refund_fee:800,refund_info:{mch_pay_order:task.tradeId,pay_order:task.platformId}}
  let calls=0
  const refunds=createRefundCommands({configuration:()=>({appId:'shop',env:0}),
    channel:{queryOrder:async()=>data},receiptOrder:async()=>({order,attempt:{platformId:task.platformId}}),
    confirmRefund:async()=>{calls++;return {acknowledged:true,state:'delivered'}}})
  return {task,data,refunds,count:()=>calls}
}
test('full refund of one charge remains full when another charge on the same order is still delivered',async()=>{
  const {task,refunds,count}=receipt()
  assert.equal((await refunds.inspect(task)).outcome,'refunded')
  assert.equal(count(),1)
})
test('unrelated or incomplete receipts cannot settle the command',async()=>{
  for(const bad of [{env_type:2},{order_type:8},{refund_fee:1},{order_id:'other'},{refund_info:{}},
    {refund_info:{mch_pay_order:'trade-123',pay_order:'another'}},{openid:'other'}]){
    const {task,data,refunds,count}=receipt()
    Object.assign(data,bad)
    await assert.rejects(refunds.inspect(task),/REFUND_DETAILS_MISMATCH/)
    assert.equal(count(),0)
  }
  for(const [status,outcome] of [[5,'processing'],[7,'failed']]){
    const {task,data,refunds,count}=receipt()
    data.status=status
    assert.equal((await refunds.inspect(task)).outcome,outcome)
    assert.equal(count(),0)
  }
})
test('orders without an independently bound payment attempt remain on the legacy refund path',()=>{
  const {refundable}=require('../core/refund-command')
  const now=Date.now()
  const row={_id:'legacy',env:0,price:300,productId:'day',orderType:0,openid:'buyer',state:'delivered',paidAt:now-3000,platformId:'wx'}
  assert.equal(refundable(row,null,row._id,now),null)
})

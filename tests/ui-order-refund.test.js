'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {collect,materialize}=require('../tools/client-files')

test('tapping 退款中 checks the original payment once without expanding details or issuing another refund',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-order-refund-'))
  t.after(()=>{delete global.wx;delete global.Page;fs.rmSync(dir,{recursive:true,force:true})})
  materialize(dir,collect({standalone:true}))
  const template=fs.readFileSync(path.join(dir,'pages/orders/index.wxml'),'utf8')
  const button=template.match(/<button\s[^>]*item\.status === 'refunding'[^>]*>/)?.[0]
  assert.ok(button)
  assert.match(button,/item\.refreshable/)
  assert.match(button,/data-id="{{item.orderId}}"/)
  assert.match(button,/catchtap="onCheck"/)
  assert.match(button,/disabled="{{busy \|\| !!loading}}"/)
  assert.doesNotMatch(button,/onToggle|onResume/)

  const orderId='M20261220-123456-BCE234',tap={currentTarget:{dataset:{id:orderId}}}
  const pending={orderId,tradeId:orderId+'-02',refundTradeId:orderId+'-01',pendingRefund:true,
    state:'delivered',status:'refunding',price:300,days:1,createdAt:Date.now()}
  const calls=[]
  t.mock.method(require(path.join(dir,'utils/membership')),'call',async(action,data)=>{
    calls.push({action,data})
    if(action==='orderHistory')return {orders:[pending]}
    return {orderId,state:'refunded',order:{...pending,state:'refunded',status:'refunded',pendingRefund:false,refundAmount:300}}
  })
  let page
  global.wx={getStorageSync(){},removeStorageSync(){},setStorageSync(){},pageScrollTo(){}}
  global.Page=p=>{page={...p,setData(values,done){Object.assign(this.data,values);if(done)done()}}}
  require(path.join(dir,'pages/orders/index'))
  page.onLoad()
  await page.onShow()
  assert.equal(page.data.rows[0]?.statusText,'退款中',page.data.error)
  await Promise.all([page.onCheck(tap),page.onCheck(tap)])
  assert.equal(page.data.expanded,'')
  assert.equal(page.data.rows[0].statusText,'已退款',page.data.feedback)
  await page.onCheck(tap)
  page.onUnload()
  assert.deepEqual(calls.map(c=>c.action),['orderHistory','syncOrder'])
  assert.deepEqual(calls[1].data,{orderId,tradeId:pending.refundTradeId,orderProtocol:2})
})

'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {collect,materialize}=require('../tools/client-files')

const event=(data,value)=>({currentTarget:{dataset:{idx:0,...data}},detail:{value}})
const submit=event({mode:'submitRefund'})

async function setup(t,{dev=false,role='owner',permit=true,channel='wx',trade={},outcome='processing',lose=false,shop}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-refund-ui-'))
  t.after(()=>{delete global.wx;delete global.Page;fs.rmSync(dir,{recursive:true,force:true})})
  materialize(dir,collect({standalone:true}))
  const actor={dev,actorId:'owner-id',role,permissions:['orders.list','orders.detail','orders.check','orders.refund','orders.release']}
  if(permit)actor.permissions.push('orders.submitRefund')
  const selected={tradeId:'M20261231-02',maxRefund:799,canSubmitRefund:true,channelName:'普通支付',
    payment:{channel,amount:1200,refundAmount:401,transactionId:'tx2',granted:true,parts:[]},...trade}
  const order={id:'M20261231',title:'月卡',version:17,events:[],status:'success',trades:[selected]}
  const writes=[],checks=[],prompts=[],toasts=[]
  const config={confirm:true}
  const target={dev,async invoke(service,data){
    if(service==='order'){
      checks.push(data)
      if(shop)throw Error('Order temporarily unreachable')
      return {status:'completed',outcome}
    }
    if(shop)return shop.app.admin(data,shop.operator)
    if(data.action==='profile')return {ok:true,profile:actor}
    if(data.action==='orders.detail')return {ok:true,profile:actor,data:structuredClone(order)}
    if(data.action==='orders.list'){
      const {trades,...row}=order
      return {ok:true,profile:actor,data:{items:[row],cursor:null}}
    }
    writes.push(data)
    if(lose&&writes.length===1)throw Error('lost response')
    return {ok:true,profile:actor,data:{queued:true,id:'task-01'}}
  }}
  t.mock.method(require(path.join(dir,'utils/cloud-target')),'target',()=>target)
  if(lose)t.mock.timers.enable({apis:['setTimeout']})
  let page
  global.Page=x=>{page={...x,setData(values){for(const [key,value] of Object.entries(values)){
    if(key.startsWith('form.'))this.data.form[key.slice(5)]=value
    else this.data[key]=value
  }}}}
  global.wx={pageScrollTo(){},showToast:({title})=>toasts.push(title),
    showModal:dialog=>{prompts.push(dialog);if(config.onConfirm)config.onConfirm();dialog.success({confirm:config.confirm})}}
  require(path.join(dir,'admin/commerce/index'))
  page.onLoad({section:'orders',orderId:shop?.orderId||order.id})
  await page.onShow()
  assert.ok(page.data.order,page.data.error)
  return {dir,page,writes,checks,prompts,toasts,config,actor,order}
}

test('host and standalone get the same refund editor and action from shared UI',()=>{
  const host=collect(),pure=collect({standalone:true})
  for(const file of ['index.js','orders.wxml','editor.wxml','refund.js']){
    const key='admin/commerce/'+file
    assert.ok(host.has(key))
    assert.equal(host.get(key),pure.get(key))
  }
  const orders=fs.readFileSync(host.get('admin/commerce/orders.wxml'),'utf8')
  assert.match(orders,/data-mode="submitRefund"/)
  assert.doesNotMatch(orders,/data-mode="refund"/)
  assert.match(orders,/bindtap="continueRefund"/)
  assert.match(orders,/data-mode="release"/)
})

test('refund defaults to the remaining balance, requires explicit amount and trade confirmation, and keeps pending distinct from paid out',async t=>{
  const {page,writes,checks,prompts,toasts,config}=await setup(t)
  page.action(submit)
  assert.equal(page.data.form.amount,'7.99')
  assert.equal(page.data.form.refundAmountText,'¥7.99')
  assert.equal(page.data.form.refundReason,'3')
  assert.equal(page.data.form.reasons[page.data.form.refundReason],'主动退款')
  config.confirm=false
  await page.submit()
  assert.match(prompts[0].title,/确认退款 ¥7\.99/)
  assert.equal(prompts[0].confirmText,'确认退款')
  for(const value of ['¥7.99','M20261231-02','普通支付','退款原因 主动退款'])assert.ok(prompts[0].content.includes(value),value)
  assert.equal(writes.length,0)
  config.confirm=true
  await Promise.all([page.submit(),page.submit()])
  assert.deepEqual(writes.map(w=>w.action),['orders.submitRefund'])
  assert.deepEqual(writes[0].payload,{orderId:'M20261231',tradeId:'M20261231-02',version:17,reason:'发起退款',amount:799,refundReason:'3'})
  assert.deepEqual(checks,[{action:'checkPaymentTask',taskId:'task-01'}])
  assert.match(toasts.at(-1),/处理中/)
  assert.doesNotMatch(toasts.at(-1),/成功|已退款|已退回/)
})

test('reject malformed amounts, submit exact cents, preserve optional remarks and picker value',async t=>{
  const {page,writes,prompts}=await setup(t)
  page.action(submit)
  for(const input of ['','0','-1','8.00','1.123','1e1','1,00','￥2','1.']){
    page.edit(event({field:'amount'},input))
    await page.submit()
    assert.match(page.data.error,/金额/)
  }
  assert.equal(prompts.length,0)
  page.edit(event({field:'amount'},'0.01'))
  assert.equal(page.data.form.refundAmountText,'¥0.01')
  page.edit(event({field:'reason'},' 已核对 '))
  page.edit(event({field:'refundReason'},'0'))
  await page.submit()
  assert.equal(writes[0].payload.amount,1)
  assert.equal(writes[0].payload.reason,'已核对')
  assert.equal(writes[0].payload.refundReason,'0')
})

test('no submission on unsupported channels, non-owner, missing action, stale backend, offline preview or an outstanding refund',async t=>{
  for(const options of [{channel:'ios'},{channel:'unknown'},{role:'finance'},{permit:false},{dev:true},
    {trade:{canSubmitRefund:undefined}},{trade:{maxRefund:0}},{trade:{reserved:123}},{trade:{refundState:'uncertain'}}]){
    const {page,writes,checks}=await setup(t,options)
    page.action(submit)
    assert.equal(page.data.editing,false,JSON.stringify(options))
    assert.deepEqual([writes,checks],[[],[]])
  }
})

test('closing a legacy registration never creates a refund command or calls Order',async t=>{
  const {page,writes,checks,prompts}=await setup(t,{trade:{
    recordId:'legacy',reserved:400,requested:true,maxRefund:0,canSubmitRefund:false,claimState:'待平台结果'
  }})
  assert.equal(page.data.canRelease,true)
  page.action(submit)
  assert.equal(page.data.editing,false)
  page.action(event({mode:'release'}))
  await page.submit()
  assert.equal(prompts[0].title,'关闭退款登记')
  assert.deepEqual(writes.map(w=>[w.action,w.payload.recordId]),[['orders.release','legacy']])
  assert.deepEqual(checks,[])
})

test('leaving the admin page or losing permission during confirmation invalidates the refund',async t=>{
  for(const hide of [true,false]){
    const {page,writes,config,actor}=await setup(t)
    page.action(submit)
    config.onConfirm=()=>hide?page.onHide():actor.permissions.pop()
    await page.submit()
    assert.equal(writes.length,0)
  }
})

test('lost replies reuse the same confirmed request',async t=>{
  const {page,writes,checks,prompts}=await setup(t,{lose:true})
  page.action(submit)
  await page.submit()
  assert.equal(page.data.retrying,true)
  assert.equal(checks.length,0)
  await page.submit()
  assert.equal(prompts.length,1)
  assert.equal(writes.length,2)
  assert.deepEqual(writes[0],writes[1])
  assert.equal(checks.length,1)
})

test('an assembled admin page queues a real service task offline, reloads it after interrupted delivery, and only checks that task',async t=>{
  const shop=require('../examples/standard').instance()
  const receipt=await shop.place()
  await shop.app.payment(shop.provider.delivery(receipt),shop.callback)
  const {page,checks,toasts}=await setup(t,{shop:{...shop,orderId:receipt.orderId}})
  page.action(submit)
  assert.equal(page.data.form.amount,'12.00')
  page.edit(event({field:'amount'},'4'))
  await page.submit()
  assert.match(toasts.at(-1),/待确认/)
  const [trade]=page.data.order.trades
  assert.equal(trade.refundState,'queued')
  assert.equal(trade.canSubmitRefund,false)
  assert.equal(trade.canQueryRefund,true)
  assert.match(trade.refundStatus,/¥4\.00/)
  assert.equal(page.data.order.refundAmount,0)
  assert.equal(page.data.order.net,1200)
  assert.ok(trade.refundTaskId)
  await page.continueRefund(event())
  assert.deepEqual(checks.map(c=>c.taskId),[trade.refundTaskId,trade.refundTaskId])
  assert.equal(page.data.order.trades[0].refundTaskId,trade.refundTaskId)
})

test('confirmed failure, unknown response, partial return and full return have distinct messages',async t=>{
  const {dir}=await setup(t)
  const {resultMessage}=require(path.join(dir,'admin/commerce/refund'))
  for(const [result,pattern] of [
    [{status:'completed'},/待确认/],[{status:'queued'},/处理中/],
    [{status:'failed'},/失败/],[{status:'cancelled'},/取消/],
    [{status:'completed',outcome:'partial'},/部分退款/],
    [{status:'completed',outcome:'refunded'},/全额退款/]
  ])assert.match(resultMessage(result),pattern)
})

test('resume a pending refund only by its own id and keep a generic completed task distinct from a successful refund',async t=>{
  for(const refundState of ['queued','processing','uncertain']){
    const {page,writes,checks,toasts}=await setup(t,{outcome:'uncertain',
      trade:{refundState,refundTaskId:'refund-task',recordId:'registration',checkId:'check-task',maxRefund:0,canSubmitRefund:false}})
    await Promise.all([page.continueRefund(event()),page.continueRefund(event())])
    assert.equal(writes.length,0)
    assert.deepEqual(checks,[{action:'checkPaymentTask',taskId:'refund-task'}])
    assert.match(toasts.at(-1),/待确认/)
  }
  const {page,checks}=await setup(t,{trade:{recordId:'registration',checkId:'check-task'}})
  await page.continueRefund(event())
  assert.deepEqual(checks,[])
})

test('the refunding status checks the original task once, then only displays a confirmed settlement',async t=>{
  const {page,order,writes,checks,dir}=await setup(t,{trade:{canSubmitRefund:false,
    refundState:'processing',refundTaskId:'task-a',refundTaskAmount:799}})
  const view=fs.readFileSync(path.join(dir,'admin/commerce/orders.wxml'),'utf8')
  assert.match(view,/catchtap="queryRefund"/)
  assert.equal(page.data.order.statusText,'退款中')
  const tap={currentTarget:{dataset:{id:order.id}}}
  await Promise.all([page.queryRefund(tap),page.queryRefund(tap)])
  assert.equal(page.data.order.statusText,'退款中')
  assert.equal(page.data.order.refundAmount,undefined)
  assert.deepEqual(checks,[{action:'checkPaymentTask',taskId:'task-a'}])
  Object.assign(order,{status:'refunded',statusText:'已退款',refundAmount:1200,net:0})
  Object.assign(order.trades[0].payment,{refunded:true,refundAmount:1200})
  await page.queryRefund(tap)
  assert.equal(page.data.order.statusText,'已退款')
  assert.equal(page.data.order.trades[0].canQueryRefund,false)
  assert.doesNotMatch(page.data.order.trades[0].refundStatus,/处理中|待确认/)
  await page.queryRefund(tap)
  assert.equal(checks.length,2)
  assert.deepEqual(writes,[])
})

test('the list status looks up its own order without issuing a new refund, then refreshes the list',async t=>{
  const {page,order,checks,writes}=await setup(t,{trade:{refundState:'uncertain',refundTaskId:'original',
    refundTaskAmount:500,canSubmitRefund:false}})
  Object.assign(order,{status:'refunding',statusText:'退款中'})
  await page.select('orders',{})
  const tap={currentTarget:{dataset:{id:order.id}}}
  await page.queryRefund({currentTarget:{dataset:{id:'another'}}})
  assert.equal(checks.length,0)
  await page.queryRefund(tap)
  assert.deepEqual(checks,[{action:'checkPaymentTask',taskId:'original'}])
  assert.equal(page.data.items[0].statusText,'退款中')
  assert.equal(page.data.detail,false)
  Object.assign(order,{status:'success',statusText:'已完成',partial:true})
  Object.assign(order.trades[0],{refundState:'completed',refundTaskId:''})
  await page.queryRefund(tap)
  assert.equal(page.data.items[0].statusText,'部分退款')
  assert.equal(checks.length,1)
  assert.deepEqual(writes,[])
})

test('returning from detail keeps a pending refund visible on the same financial snapshot only',async t=>{
  const {page,order,checks,writes}=await setup(t,{trade:{refundState:'processing',refundTaskId:'original',
    refundTaskAmount:500,canSubmitRefund:false}})
  order.version='snapshot-1'
  order.statusText='已完成'
  await page.load()
  await page.select('orders',{})
  const tap={currentTarget:{dataset:{id:order.id}}}
  assert.equal(page.data.items[0].statusText,'退款中')
  await page.queryRefund(tap)
  assert.equal(page.data.items[0].statusText,'退款中')
  assert.deepEqual(checks,[{action:'checkPaymentTask',taskId:'original'}])
  Object.assign(order,{version:'snapshot-2',status:'refunded',statusText:'已退款',refundAmount:1200})
  await page.load()
  assert.equal(page.data.items[0].statusText,'已退款')
  assert.equal(page.data.items[0].refunding,false)
  assert.deepEqual(writes,[])
})

test('status tap never dispatches a queued command or a second request after a failed refund',async t=>{
  const {page,order,checks,writes}=await setup(t,{trade:{refundState:'queued',refundTaskId:'original',canSubmitRefund:false}})
  order.statusText='已完成'
  const tap={currentTarget:{dataset:{id:order.id}}}
  assert.equal(page.data.order.statusText,'退款中')
  Object.assign(order.trades[0],{refundState:'failed',refundTaskId:''})
  await page.queryRefund(tap)
  assert.equal(page.data.order.statusText,'已完成')
  assert.equal(page.data.order.refunding,false)
  assert.deepEqual(checks,[])
  assert.deepEqual(writes,[])
})

'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const { createCommerce, collectionsFor }=require('../index')

test('unconfigured portable package starts closed without SDK or network',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'store-server-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const {assemble}=require('../tools/server-package')
  const dir=assemble(root)
  assert.equal(dir,path.join(root,'commerce'))
  assert.throws(()=>assemble(root))
  assert.deepEqual(await require(dir).main({action:'profile'}),{error:'NOT_CONFIGURED'})
  assert.ok(!fs.existsSync(path.join(dir,'examples')))
  assert.ok(!fs.existsSync(path.join(dir,'tests')))
  assert.ok(!fs.existsSync(path.join(dir,'admin')))
  const target=JSON.parse(fs.readFileSync(path.join(dir,'application.json')))
  assert.ok(!target.appid && !target.envId)
  assert.deepEqual(target.cards,[])
})

test('catalog and benefit policy validated before exposing payment',()=>{
  const {options}=require('../examples/standard')
  const o=options()
  for(const benefits of [{},{grant(){},activeDays(){}},{recalculate(){},entitlement(){}}]){
    assert.throws(()=>createCommerce({...o,benefits}),/INVALID_GRANT_POLICY/)
  }
  assert.throws(()=>createCommerce({...o,cards:[{id:'bad',price:20,title:'Missing duration'}]}),/INVALID_PRODUCT/)
  assert.throws(()=>createCommerce({...o,cards:[...o.cards,...o.cards]}),/INVALID_PRODUCT/)
  assert.throws(()=>createCommerce({...o,names:{...o.names,staff:o.names.products}}),/INVALID_COLLECTIONS/)
  assert.equal(collectionsFor('live').orders,'live_commerce_orders')
})

test('no extensions, scoped identity, no forged logins or side effects',async()=>{
  const {instance}=require('../examples/standard')
  const {app,client,operator,admin,db}=instance()
  for(const fake of [{},{...client,ENV:'other'},{...client,APPID:'other'},{...client,SOURCE:'scf'}]){
    assert.equal((await app.member({action:'identity',...client},fake)).error,'LOGIN_REQUIRED')
  }
  assert.equal((await app.order({action:'createOrder',Event:'fake'},client)).error,'INVALID_TRIGGER')
  assert.equal((await app.member({action:'campaigns'},client)).error,'UNKNOWN_ACTION')
  assert.equal((await app.payment({Event:'xpay_goods_deliver_notify',action:'status'},client)).error,'INVALID_TRIGGER')
  assert.equal((await app.payment({Type:'Timer',TriggerName:'reconcile'},client)).error,'INVALID_TRIGGER')
  assert.equal((await app.admin({action:'profile',requestId:'test-buyer-0001',...operator},client)).ok,false)
  assert.deepEqual([...db.data.keys()],['live_commerce_products'])
  const profile=await admin('profile')
  assert.equal(profile.profile.role,'owner')
  assert.ok(!profile.profile.permissions.some(a=>/campaign|gift|voice|report\./.test(a)))
  assert.equal((await admin('custom.action')).ok,false)
  const status=await app.order({action:'status'},client)
  assert.equal(status.cards[0].enabled,true)
  assert.equal(status.rights.active,false)
  const id=await app.member({action:'identity'},client)
  assert.equal(id.openid,client.OPENID)
})

test('one native payment, replay, partial refund, full refund and audit',async()=>{
  const {instance}=require('../examples/standard')
  const {app,admin,client,provider,callback,place}=instance()
  const ref=await place()
  const delivery=provider.delivery(ref)
  assert.equal((await app.payment(delivery,client)).ErrCode,-1)
  for(const notice of [delivery,delivery])assert.equal((await app.payment(notice,callback)).ErrCode,0)
  const detail=async()=> (await admin('members.detail',{q:client.OPENID})).data
  assert.equal((await detail()).grants.length,1)
  assert.equal((await detail()).active,true)
  assert.equal((await app.order({action:'orderHistory',orderProtocol:2,numberedTrades:true},client)).orders.length,1)
  assert.equal((await admin('orders.list',{})).data.items.length,1)
  const partial=provider.refund(ref,400)
  for(const notice of [partial,partial])assert.equal((await app.payment(notice,callback)).ErrCode,0)
  assert.equal((await detail()).active,true)
  const all=provider.refund(ref,ref.amount)
  for(const notice of [all,all,delivery])assert.equal((await app.payment(notice,callback)).ErrCode,0)
  assert.equal((await detail()).active,false)
  const entries=await admin('finance.lifetime')
  assert.equal(entries.ok,true)
  assert.equal(entries.data.net,0)
  assert.equal(entries.data.gross,ref.amount)
  assert.equal(entries.data.refunds,ref.amount)
  assert.ok((await admin('audit.list')).data.items.length)
})

test('catalog publishing, manual grants and revoke use audit and idempotent writes',async()=>{
  const {instance}=require('../examples/standard')
  const {app,client,admin,place}=instance()
  const card=(await admin('products.list')).data.items[0]
  const common={id:card.id,stamp:card.stamp}
  const draft=await admin('products.save',{...common,revision:0,value:{...card.current,title:'月度会员'}})
  assert.equal(draft.ok,true)
  const publish=await admin('products.publish',{...common,revision:1,verified:true,price:card.price,productId:card.productId,reason:'发布商品'})
  assert.equal(publish.ok,true)
  assert.equal((await app.order({action:'status'},client)).cards[0].title,'月度会员')
  await app.member({action:'identity'},client)
  const input={q:client.OPENID,mode:'days',count:3,reason:'客服补偿'}
  const preview=await admin('members.preview',input)
  assert.equal(preview.ok,true)
  const change=()=>admin('members.adjust',{...input,version:preview.data.version},'same-manual-grant')
  const applied=await change()
  assert.equal(applied.data.active,true)
  assert.deepEqual(await change(),applied)
  const revoke={q:client.OPENID,mode:'revoke',grantId:applied.data.id,reason:'撤回补偿'}
  const next=await admin('members.preview',revoke)
  assert.equal((await admin('members.adjust',{...revoke,version:next.data.version})).data.active,false)
  assert.equal((await admin('finance.lifetime')).data.gross,0)
})

test('empty catalog and unregistered billing do not mint default products',async()=>{
  const {instance}=require('../examples/standard')
  const {app,client,admin,db,provider}=instance({cards:[]})
  db.command.in=()=>{throw Error('EMPTY_QUERY')}
  assert.deepEqual((await app.order({action:'status'},client)).cards,[])
  assert.deepEqual((await admin('products.list')).data.items,[])
  assert.deepEqual((await app.order({action:'orderHistory',orderProtocol:2,numberedTrades:true},client)).orders,[])
  const fake={action:'createOrder',cardId:'month',platform:'android',code:'offline-login',
    expectedEnv:0,orderProtocol:2,numberedTrades:true,productVersion:0,
    expectedPrice:1200,intentId:'standard-payment-missing'}
  const request=await app.order(fake,client)
  assert.ok(request.error && !request.paySig)
  assert.equal(provider.activity().issued,0)
  assert.ok(!db.data.has('live_commerce_orders'))
})

test('register actions and menus only with trusted roles, an explicit API version and own namespace',async()=>{
  const {instance,options}=require('../examples/standard')
  const menu={action:'ext.usage.read',title:'用量'}
  const rows={id:'usage',version:1,menu,actions:{
    'ext.usage.read':{roles:['owner','viewer'],write:false,run:ctx=>ctx.read('configs','usage-extension')},
    'ext.usage.save':{roles:['owner'],write:true,run:ctx=>ctx.atomic(async tx=>{
      const data={count:1}
      await ctx.ref('configs','usage-extension',tx).set({data})
      ctx.audit({summary:'保存用量'})
      return data
    })}
  }}
  for(const extensions of [[rows,rows],[{...rows,version:2}],[{...rows,actions:{'orders.list':rows.actions[menu.action]}}],
    [{...rows,menu:{...menu,action:'ext.usage.save'}}],[{...rows,id:'staff'}]]){
    assert.throws(()=>createCommerce({...options(),extensions}),/INVALID_EXTENSION/)
  }
  const {app,client,admin}=instance({extensions:[rows]})
  assert.deepEqual((await admin('profile')).profile.menus,[{id:'usage',...menu}])
  assert.equal((await admin('ext.usage.save')).data.count,1)
  assert.equal((await admin('ext.usage.read')).data.count,1)
  const target={openid:client.OPENID,role:'viewer',name:'查阅',expiresAt:0,enabled:true,reason:'验证查看权限'}
  assert.equal((await admin('staff.preview',target)).code,'UNVERIFIED')
  await app.member({action:'identity'},client)
  async function assign(input){
    const preview=await admin('staff.preview',input)
    assert.equal(preview.ok,true)
    assert.equal((await admin('staff.assign',{...input,token:preview.data.token})).ok,true)
  }
  await assign(target)
  const asViewer=action=>app.admin({action,requestId:'standard-viewer-1'},client)
  assert.equal((await app.order({action:'status'},client)).canManage,true)
  assert.equal((await asViewer('ext.usage.read')).data.count,1)
  assert.equal((await asViewer('ext.usage.save')).code,'DENIED')
  assert.equal((await asViewer('orders.list')).code,'DENIED')
  await assign({...target,enabled:false})
  assert.equal((await asViewer('profile')).code,'DENIED')
  assert.equal((await app.order({action:'status'},client)).canManage,false)
})

test('a registered non-subscription product revokes only the refunded receipt',async()=>{
  const {instance}=require('../examples/standard')
  const {buyout}=require('../examples/buyout')
  const cards=[{id:'atlas',title:'图集',price:680,productId:'book_atlas'}]
  const {app,client,callback,admin,provider,place}=instance({cards,benefits:buyout})
  assert.equal((await admin('members.list')).code,'DENIED')
  const receipt=await place()
  const shelf=async()=>(await app.member({action:'status'},client)).rights.shelf
  assert.equal((await app.payment(provider.delivery(receipt),callback)).ErrCode,0)
  assert.deepEqual(await shelf(),['atlas'])
  assert.equal((await app.payment(provider.refund(receipt,680),callback)).ErrCode,0)
  assert.deepEqual(await shelf(),[])
})

test('a trusted timer recovers missed payment and refund notifications',async()=>{
  const {instance}=require('../examples/standard')
  const {app,client,db,provider,place}=instance()
  const receipt=await place()
  const event={Type:'Timer',TriggerName:'reconcile'}
  const runtime={environment:{TCB_ENV:client.ENV,TRIGGER_SRC:'timer'}}
  const run=async()=>{
    const row=db.data.get('live_commerce_orders').get(receipt.orderId)
    row.nextCheckAt=Date.now()-1
    const result=await app.payment(event,{},runtime)
    assert.equal(result.checked,1)
    assert.equal(result.failed,0)
    assert.equal((await app.payment(event,{},runtime)).checked,0)
    return (await app.member({action:'status'},client)).rights.active
  }
  provider.delivery(receipt)
  assert.equal((await app.payment(event,{}, {environment:{...runtime.environment,TCB_SOURCE:'wx_client'}})).error,'INVALID_TRIGGER')
  assert.equal((await app.payment(event,{}, {environment:{...runtime.environment,TCB_ENV:'wrong'}})).error,'INVALID_TRIGGER')
  assert.equal(await run(),true)
  provider.refund(receipt,receipt.amount)
  assert.equal(await run(),false)
})

test('assembled checkout UI, sdk, handler and management use the same signed purchase and refund',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'store-wire-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const {assemble}=require('../tools/assemble')
  const {options}=require('../examples/standard')
  const app=path.join(root,'application')
  assemble(app)
  const ui=path.join(app,'miniprogram'),service=path.join(app,'cloudfunctions','commerce')
  const {createHandler}=require(path.join(service,'adapters/cloudbase/function'))
  const {db,provider,configuration,cards,names,ownerId,appid,envId,channel}=options()
  const {offerId,secret,appKey}=configuration()
  // Local fixture inputs only, without the wx-server-sdk dependency or a network.
  const target={...require(path.join(service,'application.json')),scope:'live',appid,envId,cards}
  const env={XPAY_APP_ID:appid,XPAY_OFFER_ID:offerId,XPAY_APP_SECRET:secret,XPAY_APP_KEY:appKey,
    XPAY_ENV:'0',XPAY_PURCHASES:'on',XPAY_LIVE_PUBLIC:'on',ADMIN_WRITES:'on',ADMIN_OWNER_DIGEST:ownerId}
  let user='standard-owner',page,quote,receipt
  const from=(source='wx_client')=>({environment:{TCB_ENV:envId,WX_APPID:appid,WX_SOURCE:source,
    ...(source==='wx_client'?{WX_OPENID:user}:{})}})
  const cloud={init(){},database:()=>db,getWXContext:()=>({SOURCE:'wx_client',APPID:appid,ENV:envId,OPENID:user})}
  const handle=createHandler({cloud,env,target,channel})
  const profile={service:'admin',action:'profile',requestId:'verify-protocol-ui'}
  for(const ctx of [{}, {environment:'broken'},{environment:{...from().environment,WX_OPENID:'other-user-001'}},
    {environment:{...from().environment,TCB_ENV:'other'}},from('wx_trigger')]){
    assert.equal((await handle({...profile,...from()},ctx)).ok,false)
  }
  assert.equal((await handle(profile,from())).ok,true)
  assert.equal((await handle({Type:'Timer',TriggerName:'reconcile'},from())).error,'INVALID_TRIGGER')
  assert.equal((await handle({Event:'xpay_goods_deliver_notify'},from())).ErrCode,-1)
  const configured="module.exports="+JSON.stringify({env:envId,mode:'live',cloudName:'commerce'})
  fs.writeFileSync(path.join(ui,'utils/commerce-target.js'),configured)
  const memory=new Map(),feedback=[]
  const wx={
    cloud:{init(){},async callFunction({name,data,config}){
      assert.equal(name,'commerce')
      assert.equal(config.env,envId)
      const result=await handle(data,from())
      if(data.action==='createOrder')quote=result
      return {result}
    }},
    getDeviceInfo:()=>({platform:'android'}),
    getStorageSync:key=>memory.get(key),setStorageSync:(k,v)=>memory.set(k,v),removeStorageSync:k=>memory.delete(k),
    login:({success})=>success({code:'offline-login'}),
    async requestVirtualPayment({signData,signature,paySig,success}){
      receipt=provider.accept({...quote,signData,signature,paySig})
      const notice=provider.delivery(receipt)
      assert.equal((await handle(notice,from('wx_paycallback'))).ErrCode,0)
      success()
    },
    showToast:({title})=>feedback.push(title)
  }
  const original={wx:global.wx,Page:global.Page}
  t.after(()=>Object.assign(global,original))
  Object.assign(global,{wx,Page:p=>{page=p}})
  require(path.join(ui,'pages/index/index'))
  page.setData=function(p){
    Object.assign(this.data,p)
    if(p.paymentDialog)queueMicrotask(()=>this.onAnswerPayment({currentTarget:{dataset:{token:p.paymentDialog.token,choice:'confirm'}}}))
  }
  page.onLoad({})
  await page.onShow()
  assert.equal(page.data.canManage,true)
  assert.equal(page.data.cards.length,0)
  // Publish a verified SKU from an empty database using the real UI adapter.
  const api=require(path.join(ui,'admin/api'))
  assert.equal((await api.profile()).role,'owner')
  const draft=(await api.call('products.list')).items[0]
  const item={...draft.current,enabled:true,productId:cards[0].productId}
  const common={id:item.id,stamp:draft.stamp}
  await api.write('products.save',{...common,revision:0,value:item})
  await api.write('products.publish',{...common,revision:1,verified:true,price:item.price,productId:item.productId,reason:'确认发布'})
  assert.equal(db.data.get(names.products).get(item.id).enabled,true)
  user='standard-customer'
  await page.refresh()
  assert.equal(page.data.canManage,false)
  assert.equal(page.data.cards[0].id,item.id)
  assert.equal(page.data.issue,'')
  await page.purchase()
  assert.equal(page.data.active,true)
  assert.equal(feedback.at(-1),'会员权益已到账')
  const receiptEvent=provider.refund(receipt,receipt.amount)
  assert.equal((await handle(receiptEvent,from('wx_paycallback'))).ErrCode,0)
  await page.refresh()
  assert.equal(page.data.active,false)
  user='standard-owner'
  const report=await api.call('finance.lifetime')
  assert.equal(report.gross,item.price)
  assert.equal(report.refunds,item.price)
  assert.equal(report.net,0)
  page.onUnload()
})

test('configured products remain unavailable without explicit credentials and sale authorization',async()=>{
  const {instance}=require('../examples/standard')
  for(const opts of [{configuration:()=>null},{canSell:()=>false},{configuration:()=>({env:0,appId:'wrong'})}]){
    const {app,client,provider}=instance(opts)
    const status=await app.order({action:'status'},client)
    assert.equal(status.cards[0].enabled,false)
    assert.equal(status.paymentEnv,null)
    const request=await app.order({action:'createOrder',orderProtocol:2,platform:'android',
      numberedTrades:true,cardId:'month',expectedEnv:0,expectedPrice:1200,code:'offline-login',
      intentId:'standard-disabled-purchase',productVersion:0},client)
    assert.ok(request.error&&!request.signData)
    assert.equal(provider.activity().issued,0)
  }
})

'use strict'
// One optional composition layer. Split deployments import the same factories
// directly so a membership-only service never needs a signing credential.
const { createStore } = require('../../adapters/cloudbase/store')
const { isTimer } = require('../../adapters/cloudbase/context')
const { membership } = require('../membership/index')
const orders = require('../order/index')
const withBuyerRefunds = require('../order/buyer-refunds')
const createReviewTasks = require('../order/review-tasks')
const { createPayment, createLedger, createSync, createReconciliation } = require('../payment/index')
const { receivePayment } = require('../payment/payment-notification')
const { createXpayClient } = require('../../adapters/wechat/xpay-client')
const admin = require('../admin/index')
const policy = require('../../core/reconcile-policy')

const collections = ['products','orders','transactions','rights','identities','staff',
  'configs','operations','audit','reports','ledger','tasks','imports']
function collectionsFor(scope) {
  if (!['dev','live'].includes(scope)) throw Error('INVALID_SCOPE')
  return Object.freeze(Object.fromEntries(collections.map(k=>[k,scope+'_commerce_'+k])))
}

function catalogCards(cards,benefits) {
  if (!Array.isArray(cards) || cards.length>100) throw Error('INVALID_CATALOG')
  const ids = new Set(), skus = new Set()
  return Object.freeze(cards.map(card=>{
    const {id,title,days,duration,price,productId}=card || {}
    if (typeof id!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || Object.hasOwn(Object.prototype,id) ||
        ids.has(id) || typeof title!=='string' || !title.trim() || title.length>14||/[\x00-\x1f]/.test(title) ||
        !Number.isSafeInteger(price) || price<=0 || price>1000000 ||
        (duration!=null && (typeof duration!=='string' || duration.length>60)) ||
        ((benefits===membership || days!=null) && (!Number.isSafeInteger(days)||days<0||days>36500)) ||
        (productId!==undefined && (typeof productId!=='string' || !/^[\w.-]{1,64}$/.test(productId) || skus.has(productId)))) {
      throw Error('INVALID_PRODUCT')
    }
    ids.add(id)
    if(productId) skus.add(productId)
    // Only public fields enter a customer quote.
    return Object.freeze({id,title,days:days??0,duration:duration||(benefits===membership?(days===0?'永久':days===1?'24 小时':days+' 天'):''),price,...(productId?{productId}:{})})
  }))
}

// Trusted application code registers actions once, never from a client payload.
// The menu is projected from permissions on each request. Page paths live in
// the application, never in a remote response.
function register(extensions, modules) {
  const menus=[]
  for (const ext of extensions) {
    const {id,version,actions,menu}=ext||{}
    if (typeof id!=='string'||!/^[a-z][a-z0-9-]{1,35}$/.test(id)||Object.hasOwn(modules,id) || Object.hasOwn(Object.prototype,id) ||
        version!==1 || !actions || !Object.keys(actions).length) throw Error('INVALID_EXTENSION')
    const table={}
    for (const [action,row] of Object.entries(actions)) {
      if (!action.startsWith('ext.'+id+'.') || !/^[a-zA-Z0-9_.-]{1,60}$/.test(action) ||
          !Array.isArray(row?.roles) || !row.roles.includes('owner') ||
          row.roles.some(role=>!['owner','operator','finance','viewer','support'].includes(role)) ||
          typeof row.write!=='boolean'||typeof row.run!=='function') throw Error('INVALID_EXTENSION_ACTION')
      table[action]={roles:[...row.roles],write:row.write,run:row.run}
    }
    if (menu!==undefined) {
      if (!Object.hasOwn(table,menu?.action) || typeof menu?.title!=='string' || !menu.title.trim() ||
          menu.title.length>16 || table[menu.action].write) throw Error('INVALID_EXTENSION_MENU')
      menus.push({id,title:menu.title,action:menu.action})
    }
    modules[id]={actions:table}
  }
  return menus
}

function createCommerce({
  db,appid,envId,scope,ownerId='',names=collectionsFor(scope),version='1.0.0',
  cards=[],benefits=membership,extensions=[],channel=createXpayClient(),configuration=()=>null,
  canSell=()=>false,iosEnabled=()=>false,writable=()=>false,adminEnabled=()=>true,
  triggerName='reconcile',commerce, services=['commerce'],resources,workspaceExtension
}) {
  const dev=scope==='dev'
  if (!db || typeof appid!=='string' || !appid.trim() || typeof envId!=='string' || !envId.trim() ||
      typeof ownerId!=='string' || (ownerId && !/^[a-f0-9]{32}$/.test(ownerId))) throw Error('INVALID_APPLICATION')
  const defaults=collectionsFor(scope)
  if (!names || Object.keys(defaults).some(id=>!Object.hasOwn(names,id)) ||
      Object.values(names).some(n=>typeof n!=='string'||!n.startsWith(scope+'_')||!/^[a-zA-Z0-9_-]{1,64}$/.test(n)) ||
      new Set(Object.values(names)).size!==Object.keys(names).length) throw Error('INVALID_COLLECTIONS')
  // A full refund removes that receipt's grant and folds the remaining grants
  // with the same policy. Reject an incomplete policy before listing a SKU.
  if (!['grant','recalculate','entitlement','activeDays'].every(k=>typeof benefits?.[k]==='function') ||
      (benefits!==membership && !['accessForOrder','canPurchase'].every(k=>typeof benefits[k]==='function'))) {
    throw Error('INVALID_GRANT_POLICY')
  }
  const products=catalogCards(cards,benefits)
  const store={...createStore(db,names),entitlement:benefits.entitlement,recalculate:benefits.recalculate}
  const target={scope,dev,ownerId,appid,envId,names:store.names}
  const {key,doc,read}=store
  const allowed=wx=>!!wx && wx.APPID===appid && wx.ENV===envId &&
    typeof wx.OPENID==='string' && /^[\w-]{12,64}$/.test(wx.OPENID) &&
    (wx.SOURCE==='wx_client'||(dev && ['wx_devtools','wx_localdebug'].includes(wx.SOURCE)))
  async function staff(_store,actorId,tx) {
    if (!ownerId || adminEnabled()!==true) return null
    if(actorId===ownerId)return {role:'owner',name:'负责人'}
    const r=await read(doc(tx||db,'staff',actorId))
    if (!r || r.appid!==appid || r.scope!==scope || r.enabled!==true ||
        !['support','finance','viewer','operator'].includes(r.role) ||
        (r.expiresAt!==0 && !(Number.isSafeInteger(r.expiresAt)&&r.expiresAt>Date.now())))return null
    return {role:r.role,name:r.name,exportAllowed:r.role==='finance'&&r.exportAllowed===true}
  }
  const catalog=orders.createCatalog({store,cards:products})
  const checkout=orders.createCheckout({store,catalog})
  const attempts=orders.createAttempts({store,catalog,checkout,canPurchase:benefits.canPurchase})
  const ledger=createLedger({store,attempts,checkout,benefits})
  const capabilities=()=>({orderCenterV2:true,independentOrders:true,hideOrders:true,resumeOrders:true,replaceOrders:true})
  const center=orders.createCenter({store,attempts,checkout,capabilities})
  const payment=createPayment({store,checkout,attempts,ledger,center,catalog,channel,configuration:()=>{
    const c=configuration()
    return c && c.appId===appid && c.env===0 ? c : null
  },canSell,iosEnabled})
  const order=withBuyerRefunds(orders.createOrderActions({...store,payment,center,attempts,ledger,checkout,iosEnabled}),store,target)
  const tasks=createReviewTasks({store,target,payment,enabled:()=>adminEnabled()===true&&writable()===true})
  const sync=createSync({store,attempts,ledger})
  const reconcile=createReconciliation({store,policy,payment,scheduledTrades:sync.scheduledTrades,
    booking:attempts,confirmCancellation:checkout.confirmCancellation})
  const trade=admin.createTradeAdmin({cards:Object.fromEntries(products.map(c=>[c.id,c])),timeReviews:true,
    accessForOrder:benefits.accessForOrder})
  const members=benefits===membership?admin.createMemberAdmin({trade}):null
  const productAdmin=admin.createProductAdmin({core:trade.core,ruleAt:admin.ruleAt})
  const access=admin.createAccess({services})
  const modules={
    commerce:{actions:admin.managementActions({trade,members,catalog:productAdmin}),
      ...admin.workspaceSource({trade,members})},
    staff:{actions:{...access.actions,...admin.updateActions(access,services),
      ...admin.workspaceActions({core:trade.core,access,hasMembers:!!members,
        permanent:products.some(c=>c.days===0),extension:workspaceExtension}),
      'ops.health':admin.resourceAction()}}
  }
  const menus=register(extensions,modules)
  const gateway=admin.createAdminGateway({store,target,version,modules,writable,
    member:{catalog,view:center.view,entitlement:benefits.entitlement,recalculate:benefits.recalculate},
    runtime:{allowed,staff,run:(_store,_strict,handler)=>handler()},extend:({action})=>({commerce,resources:action==='ops.health'?resources:null})})
  async function manage(event,wx) {
    const r=await gateway(event,wx)
    if (r.ok&&menus.length)r.profile.menus=menus.filter(m=>r.profile.permissions.includes(m.action)).map(m=>({...m}))
    return r
  }
  async function status(event,wx,show) {
    const id=key(wx.OPENID)
    const [rights,items,actor]=await Promise.all([
      read(doc(db,'rights',id)),show&&products.length?payment.products(appid,wx.OPENID,event.platform):[],
      staff(store,id)
    ])
    return {cards:items,rights:benefits.entitlement(rights),canManage:!!actor,serverNow:Date.now(),
      capabilities:capabilities(),paymentEnv:payment.paymentEnv(appid),iosPurchases:iosEnabled()===true}
  }
  const client=service=>async(event,wx)=>{
    if(!allowed(wx))return {error:'LOGIN_REQUIRED'}
    if(!event||typeof event!=='object'||Array.isArray(event)||Object.hasOwn(event,'Event')||
        Object.hasOwn(event,'Type'))return {error:'INVALID_TRIGGER'}
    try{
      if(event.action==='status')return await status(event,wx,service==='order')
      if(service==='member'&&event.action==='identity'){
        const now=Date.now()
        await doc(db,'identities',key(wx.OPENID)).set({data:{appid,scope,verifiedAt:now,expiresAt:now+86400000}})
        return {openid:wx.OPENID}
      }
      if(service==='order'){
        if(event.action==='createOrder'&&!products.length)return {error:'PAYMENT_UNAVAILABLE'}
        if(event.action==='checkPaymentTask')return await tasks.checkPaymentTask(key(wx.OPENID),event.taskId)
        if(order.actions.includes(event.action))return await order.handle(event,wx)
      }
      return {error:'UNKNOWN_ACTION'}
    } catch { return {error:'UNAVAILABLE'} }
  }
  async function notification(event,wx={},runtime) {
    if(!event || typeof event!=='object'||Array.isArray(event)||Object.hasOwn(event,'action')||
       Object.hasOwn(event,'service') || Object.hasOwn(event,'Event')===Object.hasOwn(event,'Type'))return {error:'INVALID_TRIGGER'}
    if(Object.hasOwn(event,'Type')){
      if(!isTimer(event,wx.SOURCE,runtime,target,triggerName))return {error:'INVALID_TRIGGER'}
      return reconcile(writable()===true && adminEnabled()===true?tasks.run:undefined)
    }
    if(wx.ENV!==envId || !wx.SOURCE || wx.APPID!==appid)return {ErrCode:-1,ErrMsg:'invalid'}
    return receivePayment({event,wx,appid,validTradeId:attempts.validTradeId,payment})
  }
  return Object.freeze({admin:manage,member:client('member'),order:client('order'),payment:notification})
}
module.exports={createCommerce,collectionsFor}

'use strict'
// Optional single-function host. No public HTTP entry, no process-global user
// identity. Real payment requires the application to opt in explicitly.
const { invocation }=require('./context')
const {reader}=require('./resources')
const { createCommerce }=require('../../modules/runtime/index')

function createHandler({target,cloud,env=process.env,extensions=[],benefits,channel,workspaceExtension}){
  if(!target || !target.envId || !target.appid || target.appid==='touristappid' ||
      !['dev','live'].includes(target.scope))return async()=>({error:'NOT_CONFIGURED'})
  if(!cloud)throw Error('MISSING_SDK')
  cloud.init({env:cloud.DYNAMIC_CURRENT_ENV})
  const live=target.scope==='live'
  const config=()=>{
    const {XPAY_APP_ID:appId,XPAY_APP_SECRET:secret,XPAY_APP_KEY:appKey,XPAY_OFFER_ID:offerId}=env
    return live && env.XPAY_ENV==='0' && appId===target.appid &&
      [appKey,secret,offerId].every(s=>typeof s==='string'&&s&&s.trim()===s)
      ?{appId,secret,appKey,offerId,env:0}:null
  }
  const service=createCommerce({
    appid:target.appid,envId:target.envId,scope:target.scope,ownerId:env.ADMIN_OWNER_DIGEST||'',
    cards:target.cards,names:target.names,version:target.version,commerce:target.commerce,
    db:cloud.database({throwOnNotFound:false}),extensions,benefits,channel,workspaceExtension,
    resources:reader(target.envId),configuration:config,triggerName:target.triggerName||'reconcile',
    canSell:()=>live && env.XPAY_PURCHASES==='on' && env.XPAY_LIVE_PUBLIC==='on',
    iosEnabled:()=>live && env.XPAY_IOS_PURCHASES==='on',
    writable:()=>env.ADMIN_WRITES==='on',adminEnabled:()=>env.ADMIN_DISABLED!=='on'
  })
  return async (event,ctx)=>{
    try {
      if(!event||typeof event!=='object'||Array.isArray(event))return {error:'INVALID_REQUEST'}
      const wx=invocation(cloud,ctx,target)
      if(Object.hasOwn(event,'Type')||Object.hasOwn(event,'Event')){
        if(!live)return {error:'INVALID_TRIGGER'}
        return await service.payment(event,wx,ctx)
      }
      switch(event.service){
        case 'order':return await service.order(event,wx)
        case 'member':return await service.member(event,wx)
        case 'admin':return await service.admin(event,wx)
        default:return {error:'UNKNOWN_SERVICE'}
      }
    } catch {
      return event?.Event?{ErrCode:-1,ErrMsg:'retry'}:{error:'UNAVAILABLE'}
    }
  }
}
module.exports={createHandler}

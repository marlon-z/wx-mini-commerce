'use strict'
const {randomBytes}=require('node:crypto')
const {permissionsFor}=require('./admin-permissions')
const invalid=(code,message,details)=>{throw Object.assign(new Error(message),{code,public:true,details})}
const deny=()=>invalid('DENIED','当前账号无管理权限')
const mask=(v,n)=>String(v||'').replace(/(?:^|\b)o[A-Za-z0-9_-]{24,31}\b|1[3-9]\d{9}|[^\s@]+@[^\s@]+|cloud:\/\/\S+/g,'[已隐藏]').replace(/[\r\n\t]/g,' ').slice(0,n)
const isObj=x=>x && typeof x==='object' && !Array.isArray(x)
function check(x,depth=0) {
  if (depth>12) invalid('BAD_REQUEST','请求过于复杂')
  if (x && typeof x==='object') for(const k of Object.keys(x)) {
    if (['__proto__','prototype','constructor'].includes(k) || k.startsWith('$') || k.includes('.')) invalid('BAD_REQUEST','参数无效')
    check(x[k],depth+1)
  }
}
const serial=x=>JSON.parse(JSON.stringify(x))
// Extensions are selected by the service factory. Their context cannot
// override authenticated fields, permissions, or transaction helpers.
function createAdminGateway({store,target,runtime,modules,member,version,
  writable: canWrite = () => false, extend, externalActions = []}) {
  const {db,key,read}=store
  const {dev,scope,ownerId,appid,names}=target
  const routes = new Map()
  for(const m of Object.values(modules)) for(const [name,route] of Object.entries(m.actions)){
    if(name==='profile'||routes.has(name)||!Array.isArray(route.roles)||!route.roles.includes('owner')||typeof route.run!=='function') throw Error('Invalid action '+name)
    routes.set(name,route)
  }
  const collection=(k,tx)=> {
    if (!Object.hasOwn(names,k) || !names[k].startsWith(scope+'_')) deny()
    return (tx||db).collection(names[k])
  }
  const ref=(k,id,tx)=>{
    if(typeof id!=='string'||!id||id.length>128||/[\/\x00]/.test(id)) invalid('BAD_KEY','编号无效')
    return collection(k,tx).doc(id)
  }
  const get=(k,id,tx)=>read(ref(k,id,tx))
  return async (event={},wx={})=>{
    let audit, auditId, committed=false
    const log=async (status,code='')=>{
      await ref('audit',auditId).set({data:{...audit,status,updatedAt:Date.now(),code}})
    }
    try {
      if(typeof wx?.OPENID!=='string'||!wx.OPENID||(wx.APPID && wx.APPID!==appid)) deny()
      if(await runtime.allowed(wx,key,deny,invalid)!==true) deny()
      if(!isObj(event)||Object.hasOwn(event,'Event')||Object.hasOwn(event,'Type')) invalid('BAD_REQUEST','请求无效')
      const actorId=key(wx.OPENID), now=Date.now()
      const actor=await runtime.staff(store,actorId)
      if(!actor) deny()
      const {name,role}=actor
      const writable=canWrite()===true
      const {permissions,exportAllowed}=permissionsFor(actor,writable,routes)
      const profile={dev,role,name,actorId,version,permissions}
      const {action,payload={},requestId}=event
      if(event.account && event.account!==actorId) invalid('STALE_SESSION','账号已变化')
      if(typeof action!=='string'||!isObj(payload)||typeof requestId!=='string'||
          !/^[A-Za-z0-9_-]{12,64}$/.test(requestId)) invalid('BAD_REQUEST','请求无效')
      if(action==='profile') return {ok:true,profile}
      const route=routes.get(action)
      auditId=now.toString(36)+'-'+randomBytes(10).toString('hex')
      audit={appid,scope,actorId,role,action:route?action:'unknown',requestId,createdAt:now,targetId:'',reason:'',summary:''}
      if(!route || !permissions.includes(action)) deny()
      const input=JSON.stringify(payload)
      if(Buffer.byteLength(input)>(['finance.import','finance.compare'].includes(action)?300:32)*1024) invalid('TOO_LARGE','请缩小处理范围')
      check(payload)
      const operationId=key(scope,appid,actorId,requestId), fingerprint=key(action,input)
      function replay(saved) {
        if(saved.fingerprint!==fingerprint||saved.actorId!==actorId||saved.action!==action) invalid('CONFLICT','操作编号已使用')
        return saved.result
      }
      const response=data=>({ok:true,profile,data})
      if(route.write){
        const saved=await get('operations',operationId)
        if(saved) return response(replay(saved))
        await log('started')
      }
      let used=false
      const atomic=async work=>{
        if(!route.write||used) deny()
        used=true
        const value=await db.runTransaction(async tx=>{
          const current=await runtime.staff(store,actorId,tx)
          if(!current||current.role!==role||canWrite()!==true) deny()
          const old=await get('operations',operationId,tx)
          if(old) {
            const data=replay(old)
            await ref('audit',auditId,tx).set({data:{...audit,status:'completed',summary:'重试已确认',updatedAt:Date.now()}})
            return data
          }
          const result=serial(await work(tx) ?? {})
          if(Buffer.byteLength(JSON.stringify(result))>16384) invalid('TOO_LARGE','请缩小单次修改范围')
          const updatedAt=Date.now()
          await ref('operations',operationId,tx).set({data:{scope,appid,actorId,action,fingerprint,requestId,result,createdAt:now}})
          await ref('audit',auditId,tx).set({data:{...audit,status:'completed',updatedAt,code:''}})
          return result
        })
        committed=true
        return value
      }
      const ctx={...(extend ? extend({action,role,now,deny}) : {}),exportAllowed,openid:wx.OPENID,actorId,ownerId,appid,role,now,dev,scope,action,requestId,version:profile.version,
        member,key,ref,read:get,collection,db:{command:db.command},fail:invalid,atomic,
        service:n=>Object.hasOwn(modules,n)?modules[n]:deny(),
        audit(meta){
          for(const k of ['reason','summary','targetId']) if(meta[k]) audit[k]=mask(meta[k],k==='targetId'?90:160)
        }}
      const data=await runtime.run(store,!!route.write,()=>route.run(ctx,payload))
      if(route.write&&!committed) {
        if(!externalActions.includes(action)) invalid('NOT_COMMITTED','操作未完成')
        return response(await atomic(()=>data))
      }
      if(!route.write) await log('completed')
      return response(data)
    } catch(err) {
      const code=err.public?err.code:'UNAVAILABLE'
      if(audit&&!committed) {
        try {
          if(!err.public && (await get('audit',auditId))?.status==='completed') return {ok:false,code,message:'请重试查询操作结果'}
          await log('failed',code)
        } catch(_) {}
      }
      return {ok:false,code,message:err.public?err.message:'服务暂不可用，请稍后重试',...(err.public&&err.details?{details:err.details}:{})}
    }
  }
}
module.exports={createAdminGateway}

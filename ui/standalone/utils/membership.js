'use strict'
const target=require('./cloud-target').target()
async function call(action,data={}){
  const event={...data,action}
  if(action==='status'){
    try{event.platform=wx.getDeviceInfo?wx.getDeviceInfo().platform:wx.getSystemInfoSync().platform}catch(_){}
  }
  const r=await target.invoke(action==='identity'?'member':'order',event)
  if(!r||r.error){
    const message=r?.error==='OFFLINE'?'请先连接会员服务':'暂时无法处理，请稍后重试'
    throw Object.assign(Error(message),{code:r?.error||'UNAVAILABLE'})
  }
  if(action!=='status')return r
  if(!Array.isArray(r.cards)||!r.rights||!Number.isSafeInteger(r.serverNow))throw Error('请刷新会员信息')
  const cards=r.cards.map(c=>({...c,duration:c.days===1?'24 小时':c.days?c.days+' 天':'永久'}))
  return {...r,active:!!r.rights.active,permanent:!!r.rights.permanent,
    expiresAt:r.rights.expiresAt||0,offset:r.serverNow-Date.now(),cards}
}
module.exports={call}

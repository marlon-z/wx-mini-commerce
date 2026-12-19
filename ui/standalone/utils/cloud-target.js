'use strict'
const {mode,env,cloudName}=require('./commerce-target')
const {isTimelineScene}=require('./timeline')
const offline=mode==='offline'&&!env
const live=mode==='live'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/.test(env)&&/^[a-zA-Z][a-zA-Z0-9_-]{0,59}$/.test(cloudName)
let initialized=false
function initialize(){
  if(!live||initialized||isTimelineScene()||!wx.cloud)return
  try{
    wx.cloud.init({env,traceUser:false})
    initialized=true
  }catch(_){ /* Recheck availability on the next full-app request. */ }
}
function localPreview(){
  if(!offline)return false
  let version
  try{version=wx.getAccountInfoSync().miniProgram.envVersion}catch(_){}
  if(version)return version==='develop'
  // A tourist project can lack an account. Never enable local admin for an
  // unidentified phone or expose this gate to a server-backed configuration.
  try{return wx.getDeviceInfo().platform==='devtools'}catch(_){return false}
}
async function invoke(service,event){
  if(!['admin','order','member'].includes(service)||isTimelineScene())throw Error('服务不可用')
  if(localPreview())return require('./offline').read(service,event)
  if(!live)return service==='admin'?{ok:false,code:'DENIED',message:'请先连接管理服务'}:{error:'OFFLINE'}
  initialize()
  if(!initialized)throw Error('请稍后重试')
  const reply=await wx.cloud.callFunction({name:cloudName,config:{env},data:{...event,service}})
  return reply.result
}
const config=Object.freeze({dev:!live,env,offline,invoke})
module.exports={target:()=>config,initialize,storageScope:()=>live?'commerce_'+env:'commerce_offline'}

'use strict'
const {releaseSource,AccessError}=require('../../adapters/github/releases')
const {publishedTags,releaseIdentity}=require('./release-record')
const {validateRelease,compareVersions}=require('./update-policy')
const TTL=5*60*1000

// An advisory result cannot supply a plan, a service diff or an upgrade grant.
// A server can legitimately skip a client-only patch, and vice versa.
async function compareRelease(source,pin,current){
  const rows=await source.releases()
  const tags=publishedTags(rows)
  const target=tags[0]?.slice(1)
  const unverified=reason=>({state:'unverified',target,reason})
  const clientIndex=tags.indexOf('v'+current)
  const serverIndex=tags.indexOf('v'+pin.version)
  if(clientIndex<0||serverIndex<0)return unverified('当前构建未匹配正式版，请核对版本来源')
  const last=Math.max(clientIndex,serverIndex)
  if(last>8)return unverified('跨越多个版本，请先核对升级路径')
  const byTag=new Map(rows.filter(r=>r.draft===false&&r.prerelease===false).map(r=>[r.tag_name,r]))
  const records=tags.slice(0,last+1).map(tag=>releaseIdentity(byTag.get(tag)))
  const deployed=records[serverIndex]
  if(deployed.sha256!==pin.sha256 || (pin.commit && deployed.commit!==pin.commit)){
    return unverified('云端构建与发行记录不符，请核对部署版本')
  }
  if(last===0)return {state:'current',target}

  // Inspect immutable declarations only. Do not download or execute code.
  const manifests=await Promise.all(records.slice(0,last).map(r=>source.manifest(r.commit)))
  let cloud=false,client=false
  for(const [i,raw] of manifests.entries()){
    let step
    try{step=validateRelease(raw,tags[i].slice(1))}
    catch{return unverified('发行说明未通过核验，请核对升级要求')}
    const needsCloud=i<serverIndex && step.cloud
    const needsClient=i<clientIndex && step.client
    if(!step.compatible || step.migration || !step.rollback ||
       (needsClient && compareVersions(current,step.minimum)<0) ||
       (needsCloud && compareVersions(pin.version,step.minimum)<0)){
      return unverified('新版需要适配，请先核对升级方案')
    }
    cloud ||= needsCloud
    client ||= needsClient
  }
  return {state:cloud||client?'available':'current',target,cloud,client,review:client}
}

// One warm-instance slot, scoped to the deployment, client and credential.
// Normal page reads only peek. Failed attempts never refresh a previous success.
function createReleaseCheck({env=process.env,send,now=Date.now}={}){
  let slot
  return async function check(ctx,current,explicit){
    const pin=ctx.commerce
    const base={server:pin.version,current}
    const token=env.COMMERCE_RELEASE_TOKEN || ''
    const key=JSON.stringify([ctx.appid,ctx.scope,pin.version,pin.sha256,pin.commit,current])
    const time=now()
    if(slot && slot.key===key && slot.token===token){
      if(slot.value && time>=slot.at && time<slot.until)return slot.value
      if(explicit && slot.pending)return slot.pending
    }
    if(!explicit)return {...base,state:'idle'}
    const entry={key,token}
    slot=entry
    entry.pending=(async()=>{
      let result
      try{
        result=await compareRelease(releaseSource(token,send),pin,current)
      }catch(error){
        let reason='暂时无法核实正式版，请稍后重试'
        if(error instanceof AccessError)reason=token?'商业库授权不可用，请核对读取权限':'请为管理云函数配置商业库只读授权'
        else if(error?.name==='TimeoutError')reason='检查更新超时，请稍后重试'
        result={state:'error',reason}
      }
      entry.at=now()
      entry.until=entry.at+(result.state==='error'?15000:TTL)
      entry.value={...base,...result}
      if(result.state!=='error')entry.value.checkedAt=entry.at
      entry.pending=null
      return entry.value
    })()
    return entry.pending
  }
}
module.exports={createReleaseCheck}

'use strict'
const {releaseSource,AccessError,readPages}=require('../../adapters/github/releases')
const {publishedTags,releaseIdentity}=require('./release-record')
const {validateRelease,compareVersions}=require('./update-policy')
const TTL=5*60*1000

function pageSource(doc){
  const records=new Map()
  if(!Array.isArray(doc.releases)||doc.releases.length===0||doc.releases.length>400||
     doc.releases[0]?.version!==doc.version)throw Error('INVALID_CATALOG')
  let prior
  for(const row of doc.releases){
    if(typeof row.commit!=='string'||!/^[0-9a-f]{40}$/.test(row.commit)||
       typeof row.sha256!=='string'||!/^[0-9a-f]{64}$/.test(row.sha256)||
       typeof row.publishedAt!=='string'||!Number.isFinite(Date.parse(row.publishedAt))||
       (prior && compareVersions(prior,row.version)<=0))throw Error('INVALID_RECORD')
    validateRelease(row.release,row.version)
    records.set(row.version,row)
    prior=row.version
  }
  return {versions:[...records.keys()],record:v=>records.get(v),manifest:r=>r.release}
}

// Within a minor line a missing patch may hide an earlier client change.
function missingPatch(versions,last){
  for(let i=1;i<=last;i++){
    const [ma,mi,patch]=versions[i].split('.').map(Number)
    const [a,b,next]=versions[i-1].split('.').map(Number)
    if(ma===a&&mi===b&&next!==patch+1)return true
  }
  return false
}

async function apiSource(api){
  const rows=await api.releases()
  const versions=publishedTags(rows).map(tag=>tag.slice(1))
  const byTag=new Map(rows.filter(r=>r.draft===false&&r.prerelease===false).map(r=>[r.tag_name,r]))
  return {versions,record:v=>releaseIdentity(byTag.get('v'+v)),manifest:r=>api.manifest(r.commit)}
}

// One total deadline. Only transport or missing evidence can trigger fallback.
// Never replace a valid compatibility warning with another source's verdict.
async function lookup(pin,current,token,send){
  const deadline=AbortSignal.timeout(6500)
  try{
    const file=pageSource(await readPages(send))
    const deployed=file.record(pin.version)
    const last=Math.max(file.versions.indexOf(current),file.versions.indexOf(pin.version))
    if(file.record(current) && deployed && !missingPatch(file.versions,last) && deployed.sha256===pin.sha256 &&
       (!pin.commit||deployed.commit===pin.commit)){
      return await compareRelease(file,pin,current)
    }
  }catch{
    // A cold deployment or a stale CDN response must not disable checking.
  }
  const api=releaseSource(token,send,deadline)
  return compareRelease(await apiSource(api),pin,current)
}

// An advisory result cannot supply a plan, a service diff or an upgrade grant.
// A server can legitimately skip a client-only patch, and vice versa.
async function compareRelease(source,pin,current){
  const {versions}=source
  const target=versions[0]
  const unverified=reason=>({state:'unverified',target,reason})
  const clientIndex=versions.indexOf(current)
  const serverIndex=versions.indexOf(pin.version)
  if(clientIndex<0||serverIndex<0)return unverified('当前构建未匹配正式版，请核对版本来源')
  const last=Math.max(clientIndex,serverIndex)
  if(last>8)return unverified('跨越多个版本，请先核对升级路径')
  if(missingPatch(versions,last))return unverified('发行记录不完整，请核对升级路径')
  const records=versions.slice(0,last+1).map(source.record)
  const deployed=records[serverIndex]
  if(deployed.sha256!==pin.sha256 || (pin.commit && deployed.commit!==pin.commit)){
    return unverified('云端构建与发行记录不符，请核对部署版本')
  }
  if(last===0)return {state:'current',target}

  // Inspect immutable declarations only. Do not download or execute code.
  const manifests=await Promise.all(records.slice(0,last).map(source.manifest))
  let cloud=false,client=false
  for(const [i,raw] of manifests.entries()){
    let step
    try{step=validateRelease(raw,versions[i])}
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
        result=await lookup(pin,current,token,send)
      }catch(error){
        let reason='暂时无法核实正式版，请稍后重试'
        if(error instanceof AccessError)reason=token?'商业库授权不可用，请核对读取权限':'无法读取公开版本，请稍后重试'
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

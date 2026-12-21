'use strict'
// Environment-wide aggregate usage only. Never expose credentials, IDs, raw SDK
// responses, or let an admin supply a function name, environment, time range or API.
const limits = Object.freeze({databaseMB:'DbSizepkg',storageMB:'StorageSizepkg',
  calls:'FunctionInvocationpkg',reads:'DbReadpkg',writes:'DbWritepkg'})
const number = v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null
const inScope=(response,envId)=>!!response&&(!Object.hasOwn(response,'EnvId')||response.EnvId===envId)
const day=now=>new Date(now+8*3600000).toISOString().slice(0,10)
function date(s) {
  const day=typeof s==='string'?s.slice(0,10):''
  return /^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&
    new Date(day).toISOString().startsWith(day)?day:''
}
function runtimeClient() {
  const {TENCENTCLOUD_SECRETID:secretId,TENCENTCLOUD_SECRETKEY:secretKey,TENCENTCLOUD_SESSIONTOKEN:token}=process.env
  if (!secretId||!secretKey||!token) return null
  const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client
  return new Client({credential:{secretId,secretKey,token},region:process.env.TENCENTCLOUD_REGION||'ap-shanghai',
    profile:{httpProfile:{reqTimeout:3,endpoint:'tcb.tencentcloudapi.com'}}})
}
async function safe(fn) {
  try {return await fn()} catch (_) {return null}
}
async function usage(client,EnvId) {
  const cycle=await safe(()=>client.DescribeEnvAccountCircle({EnvId}))
  if(!inScope(cycle,EnvId))return {}
  const from=date(cycle.StartTime),to=date(cycle?.EndTime)
  if(!from || to<=from || Date.parse(to)-Date.parse(from)>35*86400000)return {}
  const period={StartDate:from,EndDate:to,EnvId}
  const [bill,detail]=await Promise.all([
    safe(()=>client.DescribeCreditsUsage(period)),
    safe(()=>client.DescribeCreditsUsageDetail({...period,NeedUsageDetails:false}))
  ])
  const costs={}
  for(const row of inScope(detail,EnvId)&&Array.isArray(detail.Usages)?detail.Usages:[]){
    if (!row || row.EnvId!==EnvId || !row.Module || number(row.CreditsValue)===null)continue
    const key=row.Module==='FLEXDB'?'database':row.Module==='COS'?'storage':
      ['CBF','SCF'].includes(row.Module)?'functions':row.Module==='Gateway'?'gateway':'other'
    costs[key]=(costs[key]||0)+row.CreditsValue
  }
  return {from,to,used:inScope(bill,EnvId)?number(bill.DeductValue):null,costs}
}
async function capacity(client,EnvId) {
  const res=await client.DescribeBillingInfo({EnvId})
  const id=res?.EnvBillingInfoList?.find(r=>r.EnvId===EnvId)?.PackageId
  if(!id)return null
  const packages=await client.DescribeBaasPackageList({EnvId,PackageName:id,PaymentChannel:'qcloud',
    PackageTypeList:['default','vip','basic','trial']})
  const plan=packages?.PackageList?.find(p=>p.PackageName===id)
  if(!plan?.ResourceLimit)return null
  const cap=JSON.parse(plan.ResourceLimit)?.Credits?.MaxSize
  return (number(typeof cap==='string'&&/^\d+$/.test(cap)?Number(cap):cap)||null)
}
async function collect(client,EnvId) {
  if (!client || !EnvId)return {}
  const quotas=Object.entries(limits).map(async ([field,MetricName])=>{
    const response=await safe(()=>client.DescribeQuotaData({EnvId,MetricName}))
    return [field,inScope(response,EnvId)&&response.MetricName===MetricName?number(response.Value):null]
  })
  const [limit,points,stats]=await Promise.all([safe(()=>capacity(client,EnvId)),
    safe(()=>usage(client,EnvId)),Promise.all(quotas)])
  const values=Object.fromEntries(stats)
  if(!Object.values(values).some(n=>n!=null)&&points?.used==null&&!Object.keys(points?.costs||{}).length)return {}
  return {...values,...points,limit}
}
function reader(envId,create=runtimeClient) {
  let inFlight,last=null,until=0
  return async function read(now){
    // Daily counters and billing periods are labelled using Beijing time.
    if(last&&day(last.fetchedAt)!==day(now)){last=null;until=0}
    if(now<until)return last
    if(!inFlight)inFlight=safe(()=>collect(create(),envId)).then(result=>{
      const ok=!!result&&Object.keys(result).length>0
      if(ok)last={...result,fetchedAt:now}
      // Never attribute an old period's balance to a new one.
      if(!ok&&last&&(last.fetchedAt<now-3600000||last.to<=day(now)))last=null
      until=now+(ok?900000:120000)
      return last
    }).finally(()=>{inFlight=null})
    return inFlight
  }
}
module.exports={reader,collect}

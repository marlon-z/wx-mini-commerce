const {test}=require('node:test')
const assert=require('node:assert/strict')
const {reader,collect}=require('../adapters/cloudbase/resources')
const now=Date.parse('2026-12-17T12:00:00+08:00')
const EnvId='fixture'
function api(){
  const history=[]
  const services={
    DescribeQuotaData:({MetricName})=>({MetricName,Value:MetricName==='DbSizepkg'?5:0,extra:'private'}),
    DescribeBillingInfo:()=>({EnvBillingInfoList:[{EnvId,PackageId:'fixture-plan',owner:'private'}]}),
    DescribeBaasPackageList:()=>({PackageList:[{PackageName:'fixture-plan',ResourceLimit:'{"Credits":{"MaxSize":"40000"}}'}]}),
    DescribeEnvAccountCircle:()=>({StartTime:'2026-12-17 00:00:00',EndTime:'2027-01-17 00:00:00'}),
    DescribeCreditsUsage:()=>({DeductValue:75,ReportValue:22,HistoryDeducted:800}),
    DescribeCreditsUsageDetail:()=>({Usages:[{EnvId,CreditsValue:30,Module:'FLEXDB'},
      {EnvId,CreditsValue:5,Module:'SCF'},{EnvId,CreditsValue:8,Module:'CBF'},
      {EnvId:'wrong',CreditsValue:100,Module:'COS'}]})
  }
  return {history,client:Object.fromEntries(Object.entries(services).map(([k,f])=>[k,p=>{
    history.push([k,p.EnvId]);return f(p)
  }]))}
}
test('resource sources use pinned environment and avoid counting other accounts, packages or overrun',async()=>{
  const {history,client}=api()
  const fetch=reader(EnvId,()=>client)
  const items=await Promise.all(Array.from({length:12},()=>fetch(now)))
  const row=await fetch(now+60000)
  assert.equal(row.used,75)
  assert.equal(row.limit,40000)
  assert.equal(row.databaseMB,5)
  assert.equal(row.writes,0)
  assert.deepEqual(row.costs,{database:30,functions:13})
  assert.equal(items[0],row)
  assert.equal(history.length,10) // Five quotas, plan, package, cycle, bill, usage details
  assert.equal(history.filter(([k])=>k==='DescribeQuotaData').length,5)
  for(const method of ['DescribeBillingInfo','DescribeBaasPackageList','DescribeEnvAccountCircle','DescribeCreditsUsage','DescribeCreditsUsageDetail']){
    assert.equal(history.filter(([k])=>k===method).length,1)
  }
  assert.ok(history.every(([k,v])=>k.startsWith('Describe')&&v===EnvId))
  assert.doesNotMatch(JSON.stringify(row),/private|wrong|fixture/)
})
test('missing permission, mismatched metric, unknown billing and expired data are safe',async()=>{
  assert.equal(await reader(EnvId,()=>null)(now),null)
  const {client}=api()
  client.DescribeBillingInfo=()=>{throw Error('sensitive detail')}
  client.DescribeQuotaData=()=>({MetricName:'Unknown',Value:2})
  const result=await collect(client,EnvId)
  assert.equal(result.limit,null)
  assert.equal(result.writes,null)
  assert.equal(result.used,75)
  assert.doesNotMatch(JSON.stringify(result),/sensitive/)
  let enabled=true
  const get=reader(EnvId,()=>enabled?client:null)
  const row=await get(now)
  enabled=false
  assert.equal((await get(now+20*60000)).fetchedAt,row.fetchedAt)
  assert.equal(await get(now+7200000),null)
})
test('cached usage is isolated per environment and never reused across Beijing days',async()=>{
  const {client}=api()
  const a=reader(EnvId,()=>client)
  const b=reader('other',()=>null)
  const end=Date.parse('2027-01-16T23:59:55+08:00')
  const usage=await a(end)
  assert.equal(usage.used,75)
  assert.equal(await b(end),null)
  client.DescribeQuotaData=()=>null
  client.DescribeEnvAccountCircle=()=>null
  assert.equal(await a(end+10000),null)
})

test('foreign and negative metrics are never used as account totals',async()=>{
  const {client}=api()
  client.DescribeQuotaData=({MetricName})=>MetricName==='DbSizepkg'
    ? {MetricName,Value:4,EnvId:'other'} : {MetricName,Value:-1}
  client.DescribeCreditsUsage=()=>({EnvId:'other',DeductValue:32})
  const value=await collect(client,EnvId)
  assert.equal(value.databaseMB,null)
  assert.equal(value.calls,null)
  assert.equal(value.used,null)
  assert.deepEqual(value.costs,{database:30,functions:13})
})

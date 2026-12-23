'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {createAccess}=require('../modules/admin/admin-access')
const {updateActions}=require('../modules/admin/commerce-update')
const {dispatcher}=require('../modules/admin/commerce-dispatch')

const key=(...a)=>createHash('sha256').update(JSON.stringify(a)).digest('hex').slice(0,32)
const env={COMMERCE_CI_ENABLED:'on',COMMERCE_GITHUB_REPO:'org/project',COMMERCE_GITHUB_REF:'main',COMMERCE_GITHUB_TOKEN:'local-placeholder'}
const pin={version:'1.5.0',sha256:'a'.repeat(64)},now=1797670000000
function fixture(remote=true) {
  let row=null
  const calls=[]
  let txActive=false
  const send=async(url,options)=>{assert.equal(txActive,false);calls.push({url,options});return {status:204}}
  const actions=updateActions(createAccess({services:['admin']}),['admin'],()=>remote?dispatcher(env,send):null)
  const ctx={role:'owner',actorId:key('owner'),ownerId:key('owner'),now,key,scope:'dev',appid:'app',commerce:pin,
    requestId:'request-12345',db:{command:{set:x=>x}},fail:(code,message)=>{throw Object.assign(Error(message),{code})},
    audit:()=>{},read:async(n,id)=>id==='commerce_update'?row:null,
    ref:(n,id)=>({set:async({data})=>row=data,update:async({data})=>Object.assign(row,data)}),
    async atomic(fn){try{txActive=true;return await fn({})}finally{txActive=false}}}
  const version=async()=> (await actions['studio.version'].run(ctx,{kitVersion:pin.version})).update
  const run=(action,payload={})=>actions['studio.'+action].run(ctx,payload)
  return {ctx,calls,version,run,get:()=>row,set:value=>row=value}
}
const proposal=()=>({appid:'app',scope:'dev',schema:1,base:pin.version,baseSha256:pin.sha256,
  target:'1.5.1',sha256:'b'.repeat(64),commit:'c'.repeat(40),checkedAt:now,planId:'d'.repeat(64),
  releases:[{version:'1.5.1',minimum:pin.version,notes:['修复'],cloud:true,client:false,review:false,compatible:true,migration:false,rollback:true,cloudOnly:false}],
  diff:{client:false,server:['file.js'],incompatible:[],unregistered:[],services:['admin']},
  artifacts:'e'.repeat(64),task:null,remote:{client:pin.version,host:'a'.repeat(40)}})

test('only configured owner can request checks; no user-supplied ref or token, bounded checking lease',async()=>{
  for(const invalid of [{},{COMMERCE_CI_ENABLED:''},{COMMERCE_GITHUB_REPO:'org/other/path'},{COMMERCE_GITHUB_TOKEN:''},{COMMERCE_GITHUB_REF:'refs/heads/abc'}]){
    assert.equal(dispatcher(Object.keys(invalid).length?{...env,...invalid}:invalid),null)
  }
  const off=fixture(false)
  await assert.rejects(off.run('check'),{code:'DISABLED_CI'})
  const f=fixture()
  f.ctx.role='operator'
  await assert.rejects(f.run('check'),{code:'FORBIDDEN'})
  f.ctx.role='owner'
  await assert.rejects(f.run('check',{ref:'feature'}),{code:'BAD_REQUEST'})
  await f.run('check')
  const row=f.get()
  assert.equal(row.probe.actor,f.ctx.actorId)
  assert.equal(f.calls[0].url,'https://api.github.com/repos/org/project/actions/workflows/commerce-upgrade.yml/dispatches')
  assert.equal(f.calls[0].options.redirect,'error')
  const {inputs,ref}=JSON.parse(f.calls[0].options.body)
  assert.equal(ref,'main')
  assert.equal(inputs.operation,'check')
  assert.equal(inputs.scope,'dev')
  assert.equal(inputs.id,row.probe.id)
  assert.equal(inputs.base,pin.version)
  const v=await f.version()
  assert.equal(v.remote,true)
  assert.equal(v.checking,true)
  assert.ok(!JSON.stringify([row,v,inputs]).includes('local-placeholder'))
  await assert.rejects(f.run('check'),{code:'PENDING_CI'})
  assert.equal(f.calls.length,1)
  f.ctx.now+=3600000
  assert.equal((await f.version()).checking,false)
  f.ctx.requestId+='a'
  await f.run('check')
  assert.equal(f.calls.length,2)
})
test('owner request dispatches only after transaction; cancellation and stale cross-environment tasks do not run',async()=>{
  const f=fixture(),row=proposal()
  f.set(row)
  const args={planId:row.planId,mode:'full'}
  await f.run('update',args)
  assert.equal(f.get().task.actor,f.ctx.ownerId)
  const {inputs}=JSON.parse(f.calls[0].options.body)
  assert.equal(inputs.operation,'execute')
  assert.equal(inputs.target,row.target)
  assert.equal(inputs.id,row.task.id)
  await assert.rejects(f.run('update',args))
  await assert.rejects(f.run('check'))
  await f.run('update',{...args,mode:'cancel'})
  assert.equal(f.calls.length,1)
  assert.equal(row.task.state,'cancelled')
  const off=fixture(false)
  off.set(row)
  await assert.rejects(off.run('update',args))
  row.scope='live'
  await assert.rejects(f.run('update',args))
  assert.equal(f.calls.length,1)
})
test('pending check prevents executing stale plan, stale actor cannot issue a new task',async()=>{
  const f=fixture()
  f.set(proposal())
  await f.run('check')
  assert.equal((await f.version()).canRequest,false)
  await assert.rejects(f.run('update',{planId:f.get().planId,mode:'full'}))
  f.ctx.actorId='a'.repeat(32)
  await assert.rejects(f.run('check'),{code:'FORBIDDEN'})
})
test('lost dispatch response retains one queued request; backend does not expose provider details',async()=>{
  const f=fixture()
  f.set(proposal())
  const access=createAccess({services:['admin']})
  const calls=[]
  const actions=updateActions(access,['admin'],()=>async job=>{
    calls.push(job)
    throw Error('PRIVATE_PROVIDER_METADATA')
  })
  const act=()=>actions['studio.update'].run(f.ctx,{planId:f.get().planId,mode:'full'})
  await assert.rejects(act,e=>e.code==='DISPATCH_UNKNOWN'&&!e.message.includes('PRIVATE_PROVIDER_METADATA'))
  assert.equal(f.get().task.state,'queued')
  await assert.rejects(act,{code:'STALE'})
  assert.equal(calls.length,1)
})
test('a failed check is not presented as an actionable or current plan',async()=>{
  const f=fixture()
  f.set({...proposal(),checkFailure:true})
  assert.equal((await f.version()).level,'unknown')
  await assert.rejects(f.run('update',{planId:f.get().planId,mode:'full'}))
  await f.run('check')
  assert.equal((await f.version()).checking,true)
})
test('a newly published incompatible release cannot be silently shown as up-to-date',async()=>{
  const f=fixture()
  f.set({...proposal(),target:pin.version,sha256:pin.sha256,releases:[],
    diff:{client:false,server:[],services:[],unregistered:[],incompatible:[]},
    remote:{client:pin.version,host:'a'.repeat(40),skipped:['v2.0.0']}})
  const v=await f.version()
  assert.equal(v.level,'blocked')
  assert.equal(v.canRequest,false)
  assert.match(v.reasons[0],/2\.0\.0/)
})

test('a fulfilled cloud-only patch keeps its verified plan, with no extra deployment rights',async()=>{
  const f=fixture()
  const server='2.0.3'
  f.ctx.commerce={version:server,sha256:pin.sha256}
  const row={...proposal(),base:server,target:server,sha256:pin.sha256,releases:[],
    diff:undefined,remote:{client:server,host:'a'.repeat(40)}}
  f.set(row)
  const view=await f.run('version',{kitVersion:'2.0.2'})
  assert.equal(view.edition.effective,server)
  assert.equal(view.update.level,'current')
  assert.equal(view.update.canRequest,false)
  assert.equal((await f.run('version',{kitVersion:'2.0.1'})).update.level,'unknown')
  await assert.rejects(f.run('update',{planId:row.planId,mode:'full'}),{code:'STALE'})
  assert.deepEqual(f.calls,[])
})

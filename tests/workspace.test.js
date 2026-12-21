'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {instance}=require('../examples/standard')
const {collectionsFor}=require('../modules/runtime/index')
const {createStore}=require('../adapters/cloudbase/store')
const names=collectionsFor('live')

test('a fresh installation has a complete workbench, no private extensions or simulated quota',async()=>{
  const {app,admin,place,callback,provider,client}=instance()
  const ref=await place()
  assert.equal((await app.payment(provider.delivery(ref),callback)).ErrCode,0)
  assert.equal((await app.payment(provider.refund(ref,400),callback)).ErrCode,0)
  const result=await admin('studio.overview')
  assert.ok(result.ok,result.code)
  assert.deepEqual(result.data.failed,[])
  assert.deepEqual(result.data.money,{gross:1200,refunds:400,net:800,payers:1})
  assert.equal(result.data.members.active,1)
  assert.equal(result.data.members.newMembers,1)
  assert.equal(Object.hasOwn(result.data.members,'permanent'),false)
  assert.equal(result.data.to-result.data.from,86400000)
  assert.equal(new Date(result.data.from+28800000).getUTCHours(),0)
  assert.equal((await admin('studio.overview',{from:result.data.to-94*86400000})).code,'INVALID_RANGE')
  assert.equal((await admin('ops.health')).data.resources,null)
  const id=(await admin('orders.list')).data.items[0].id
  assert.equal((await admin('studio.search',{q:id})).data.items[0].id,id)
  assert.equal((await admin('studio.search',{q:client.OPENID})).data.items[0].section,'members')
  assert.equal((await admin('studio.search',{kind:'custom',q:'unknown'})).code,'FORBIDDEN')
  assert.deepEqual((await admin('studio.search',{q:id,skipOrders:true})).data.items,[])
})

test('workspace enforces projected summaries, search and health roles on every request',async()=>{
  let reads=0
  const {app,db,client,admin}=instance({resources:async now=>{reads++;return {calls:25,fetchedAt:now}}})
  const {key}=createStore(db,names)
  const actor=key(client.OPENID)
  const set=role=>db.collection(names.staff).doc(actor).set({data:{
    appid:client.APPID,scope:'live',role,enabled:!!role,expiresAt:0,name:'Test'
  }})
  const call=(action,payload={})=>app.admin({action,payload,requestId:'workspace-test-1'},client)
  await admin('studio.overview')
  assert.equal(reads,0)
  for (const [role,money,members,health,search] of [
    ['viewer',true,true,true,false],['operator',false,true,true,false],
    ['finance',true,false,false,true],['support',false,false,false,true]
  ]){
    await set(role)
    const {data,profile}=await call('studio.overview')
    assert.equal(!!data.money,money)
    assert.equal(!!data.members,members)
    assert.equal(profile.permissions.includes('ops.health'),health)
    assert.equal(profile.permissions.includes('studio.search'),search)
    const resources=await call('ops.health')
    assert.equal(resources.ok,health)
    if(health)assert.equal(resources.data.resources.calls,25)
    const lookup=await call('studio.search',{kind:'members',q:client.OPENID})
    assert.equal(lookup.ok,role==='support')
  }
  assert.equal(reads,2)
  await set('')
  assert.equal((await call('studio.overview')).ok,false)
  assert.equal((await call('ops.health')).ok,false)
  assert.equal(reads,2)
})

test('resource queries ignore client selectors and data failures remain distinguishable from zero',async()=>{
  let seen
  const {admin}=instance({resources:async (...args)=>{seen=args;throw Error('private response')}})
  const result=await admin('ops.health',{envId:'foreign',force:true})
  assert.equal(result.ok,true)
  assert.equal(result.data.resources,null)
  assert.deepEqual(seen,[result.data.asOf])
  assert.doesNotMatch(JSON.stringify(result),/private response/)
})

test('registered panels and exact search use explicit projections and preserve role boundaries',async()=>{
  const panel={label:'专属统计',count:3}
  const workspaceExtension={
    fields:['panel'],scopes:{widgets:['owner','operator']},
    overview:async()=>({panel,secret:'not public',money:{net:123456}}),
    lookup:async(ctx,{q})=>({section:'widgets',id:q,title:'自定义数据',subject:'hidden'})
  }
  const {admin}=instance({workspaceExtension})
  const reply=await admin('studio.overview')
  assert.deepEqual(reply.data.panel,panel)
  assert.equal(reply.data.money.net,0)
  assert.equal(reply.data.secret,undefined)
  const result=await admin('studio.search',{kind:'widgets',q:'local-lookup'})
  assert.equal(result.data.items[0].section,'widgets')
  assert.equal(result.data.items[0].subject,undefined)
  assert.throws(()=>instance({workspaceExtension:{...workspaceExtension,fields:['money']}}),/INVALID_WORKSPACE_FIELD/)
  assert.throws(()=>instance({workspaceExtension:{...workspaceExtension,scopes:{members:['owner']}}}),/INVALID_SEARCH_SCOPE/)
  assert.throws(()=>instance({workspaceExtension:{...workspaceExtension,scopes:{widgets:['viewer']}}}),/INVALID_SEARCH_SCOPE/)
})

test('rollup or panel failures preserve independent cards and are never cached as zero',async()=>{
  let attempts=0
  const {admin}=instance({workspaceExtension:{fields:['panel'],overview:async()=>{
    if(!attempts++)throw Error('private')
    return {panel:{total:0}}
  }}})
  const a=await admin('studio.overview')
  assert.deepEqual(a.data.failed,['运营'])
  assert.equal(a.data.panel,undefined)
  assert.equal(a.data.money.net,0)
  assert.doesNotMatch(JSON.stringify(a),/private/)
  const b=await admin('studio.overview')
  assert.equal(b.data.panel.total,0)
  await admin('studio.overview')
  assert.equal(attempts,2)
  await admin('studio.overview',{refresh:true,afterReview:true})
  assert.equal(attempts,3)
})

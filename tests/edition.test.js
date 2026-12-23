'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {instance}=require('../examples/standard')
const {runtimeEdition,steps,measure}=require('../modules/admin/edition')
const {resolveEdition}=require('../ui/shared/admin/edition')
const pin=(version='2.0.4')=>({version,sha256:'a'.repeat(64),commit:'b'.repeat(40)})

test('effective edition advances through fulfilled releases only, in either direction',()=>{
  for(const [client,server,effective,missing] of [
    ['2.0.2','2.0.3','2.0.3'],['2.0.1','2.0.0','2.0.1'],['2.0.4','2.0.4','2.0.4'],
    ['2.0.2','2.0.4','2.0.3','client'],['2.0.0','2.0.4','2.0.0','client'],
    ['2.0.4','2.0.2','2.0.2','cloud'],['2.0.4','2.0.0','2.0.1','cloud'],
    ['2.0.3','2.0.2','2.0.2','cloud'],['2.0.1','2.0.4','2.0.1','client']
  ]){
    const actual=runtimeEdition(pin(server),client)
    assert.deepEqual(actual,{state:missing?'pending':'active',effective,client,server,
      needsClient:missing==='client',needsCloud:missing==='cloud'})
    assert.deepEqual(resolveEdition(actual,client),actual)
  }
  const future=[...steps,['2.0.5','cloud'],['2.0.6','both'],['2.0.7','cloud']]
  assert.equal(measure('2.0.4','2.0.5',future).effective,'2.0.5')
  assert.equal(measure('2.0.4','2.0.7',future).effective,'2.0.5')
  assert.equal(measure('2.0.4','2.0.7',future).needsClient,true)
})
test('unknown and invalid evidence cannot advance an edition or be reused across clients',()=>{
  const current=runtimeEdition(pin(),'2.0.4')
  for(const p of [null,{},pin('3.0.0'),{...pin(),commit:'bad'},{...pin(),channel:'development'},
      {...pin(),sha256:'bad'},pin('2.0.4-rc.1')]){
    assert.equal(runtimeEdition(p,'2.0.4').state,'unknown')
    assert.equal(runtimeEdition(p,'2.0.4').effective,'')
  }
  for(const c of ['2.0.9','1.0.0',false,null,{},'2.0.4-dev','2.0.4\n']){
    assert.equal(runtimeEdition(pin(),c).state,'unknown')
  }
  for(const r of [undefined,{},current,{...current,client:'2.0.2',effective:'9.9.9'},
    {...current,client:'2.0.2',needsClient:true},{...current,client:'2.0.2',server:'invalid'}]){
    assert.equal(resolveEdition(r,'2.0.2').state,'unknown')
  }
})
test('current release requirements match the offline edition history',()=>{
  const release=require('../release.json')
  assert.equal(release.version,require('../package.json').version)
  const {clientReleases}=require('../ui/shared/admin/edition')
  if(release.cloud)assert.deepEqual(steps.at(-1),[release.version,release.client?'both':'cloud'])
  if(release.client)assert.deepEqual(clientReleases.at(-1),[release.version,steps.at(-1)[0]])
  assert.equal(release.client,release.review)
})
test('studio returns per-request edition after shared summary cache, with no release lookup',async()=>{
  let summaries=0
  const {admin}=instance({commerce:pin(),workspaceExtension:{fields:['extra'],overview:async()=>{summaries++;return {extra:3}}}})
  const fetch=global.fetch
  let requests=0
  global.fetch=async()=>{requests++;throw Error('network')}
  try{
    for(const kitVersion of ['2.0.2','2.0.4','2.0.1']){
      const expected=runtimeEdition(pin(),kitVersion)
      for(const action of ['studio.overview','studio.version']){
        const {data,ok}=await admin(action,{kitVersion,server:'9.9.9',effective:'9.9.9'})
        assert.equal(ok,true)
        assert.deepEqual(data.edition,expected)
        assert.doesNotMatch(JSON.stringify(data.edition),/sha256|commit/)
      }
    }
    assert.ok(!Object.hasOwn((await admin('studio.overview')).data,'edition'))
    assert.equal(requests,0)
    assert.equal(summaries,1)
  }finally{global.fetch=fetch}
})

test('a later client-only build can recognize a verified old server without deploying it again',()=>{
  const {resolveNewClient,clientReleases}=require('../ui/shared/admin/edition')
  const releases=[...clientReleases,['2.0.5','2.0.4'],['2.0.6','2.0.6']]
  const fromOldServer=runtimeEdition(pin(),'2.0.5')
  assert.equal(fromOldServer.state,'unknown')
  assert.equal(resolveEdition(fromOldServer,'2.0.5').state,'unknown')
  assert.deepEqual(resolveNewClient(fromOldServer,releases),{state:'active',effective:'2.0.5',
    client:'2.0.5',server:'2.0.4',needsClient:false,needsCloud:false})
  assert.deepEqual(resolveNewClient(runtimeEdition(pin(),'2.0.6'),releases),{state:'pending',effective:'2.0.5',
    client:'2.0.6',server:'2.0.4',needsClient:false,needsCloud:true})
  assert.equal(resolveNewClient(runtimeEdition(null,'2.0.5'),releases).state,'unknown')
  assert.equal(resolveNewClient(runtimeEdition(pin(),'2.0.7'),releases).state,'unknown')
})

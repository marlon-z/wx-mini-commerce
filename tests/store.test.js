'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createStore}=require('../adapters/cloudbase/store')

test('CloudBase adapter only reads host-registered collections and does not swallow operational failures',async()=>{
  const fake={collection:name=>({doc:id=>({get:async()=>({data:{name,id}})})})}
  const names={orders:'private_orders'}
  const store=createStore(fake,names)
  names.orders='changed'
  assert.deepEqual(await store.read(store.doc(fake,'orders','abc')),{name:'private_orders',id:'abc'})
  assert.throws(()=>store.doc(fake,'private','a'))
  assert.throws(()=>store.doc(fake,'constructor','a'))
  assert.throws(()=>store.doc(fake,'orders','a/b'))
  assert.equal(await store.read({get:async()=>{throw Error('document not found')}}),null)
  await assert.rejects(store.read({get:async()=>{throw Error('request timeout')}}),/timeout/)
  assert.match(store.key('attempt','example',0,'order'),/^[0-9a-f]{32}$/)
})

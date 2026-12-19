'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { assessUpdate, validateRelease, compareVersions } = require('../modules/admin')

const release = Object.freeze({
  version:'1.1.0', minimum:'1.0.1', notes:['提升云端稳定性'],
  cloud:true, client:false, review:false, compatible:true, migration:false, rollback:true, cloudOnly:true
})
const diff = Object.freeze({
  client:false, server:['modules/admin/admin-orders.js'], incompatible:[], unregistered:[], services:['admin']
})
const check = (change={}) => assessUpdate({current:'1.0.1',target:'1.1.0',releases:[release],diff,...change})

test('versions use numeric components and accept only complete stable releases', () => {
  assert.equal(compareVersions('1.2.0','1.2.0'),0)
  assert.ok(compareVersions('1.10.0','1.9.99')>0)
  assert.ok(compareVersions('1.1.9','1.1.10')<0)
  for (const version of ['v1.2.0','1.2','01.2.0','1.2.0-rc.1','1.2.9007199254740992',null]) {
    assert.throws(()=>compareVersions(version,'1.0.0'))
    assert.equal(check({target:version}).level,'blocked')
  }
})

test('release declarations must match the tagged version and explicitly state all flags', () => {
  assert.deepEqual(validateRelease(release,'1.1.0'),release)
  assert.throws(()=>validateRelease(release,'1.1.1'))
  for (const data of [null,{}, {...release,notes:[]}, {...release,notes:[' ']}, {...release,notes:[{}]},
    {...release,minimum:'1.2.0'}, {...release,client:true}, {...release,cloud:false}, {...release,extra:true}]) {
    assert.throws(()=>validateRelease(data,'1.1.0'))
    assert.equal(check({releases:[data]}).level,'blocked')
  }
  for (const key of Object.keys(release)) {
    const copy = {...release}
    delete copy[key]
    assert.throws(()=>validateRelease(copy,'1.1.0'))
    assert.throws(()=>validateRelease({...release,[key]:0},'1.1.0'))
  }
})

test('direct, review and current reflect what actually has to be delivered', () => {
  const cloud = check()
  assert.equal(cloud.level,'direct')
  assert.equal(cloud.review,false)
  assert.equal(cloud.cloudOnly,true)
  assert.deepEqual(cloud.services,['admin'])
  const mixed = check({releases:[{...release,client:true,review:true}]})
  assert.equal(mixed.level,'review')
  assert.equal(mixed.cloudOnly,true)
  const client = check({
    releases:[{...release,client:true,review:true,cloud:false,cloudOnly:false}],
    diff:{...diff,client:true,server:[],services:[]}
  })
  assert.equal(client.level,'review')
  assert.equal(client.cloudOnly,false)
  assert.equal(client.cloud,false)
  assert.equal(assessUpdate({current:'1.0.1',target:'1.0.1',releases:[]}).level,'current')
  assert.equal(check({target:'1.0.1',releases:[]}).level,'blocked')
})

test('a multi-release jump retains stricter intermediate review and rollback requirements', () => {
  const first = {...release,client:true,review:true,cloudOnly:false,notes:['管理端有更新']}
  const last = {...release,version:'1.2.0'}
  const jump = older => check({target:last.version,releases:Object.freeze([last,older])})
  const upgrade = jump(first)
  assert.equal(upgrade.level,'review')
  assert.deepEqual(upgrade.notes,['管理端有更新','提升云端稳定性'])
  assert.equal(upgrade.client,true)
  assert.equal(upgrade.review,true)
  assert.equal(upgrade.cloudOnly,false)
  for (const issue of [{migration:true},{compatible:false},{rollback:false}]) {
    const result = jump({...first,...issue})
    assert.equal(result.level,'blocked')
    assert.equal(result.cloudOnly,false)
    assert.ok(result.reasons.length)
  }
  const step = check({target:last.version,releases:[first,{...last,minimum:'1.1.0'}]})
  assert.equal(step.level,'blocked')
  assert.equal(step.minimum,'1.1.0')
})

test('incomplete release history, conflicting files or incomplete host checks cannot grant clearance', () => {
  for (const change of [
    {releases:[]}, {releases:[null,release]}, {releases:[release,release]}, {target:'1.2.0'},
    {target:'1.0.0'}, {diff:null}, {diff:{}}, {diff:{...diff,incompatible:['admin']}},
    {diff:{...diff,unregistered:['modules/admin/missing.js']}}, {diff:{...diff,client:true}},
    {diff:{...diff,services:[]}}, {diff:{...diff,server:[],services:[]}},
    {releases:[{...release,cloud:false,cloudOnly:false}]}
  ]) {
    const result = check(change)
    assert.equal(result.level,'blocked',JSON.stringify(change))
    assert.equal(result.cloudOnly,false)
    assert.ok(result.reasons.length)
  }
  const conflict = check({diff:{...diff,client:true}})
  assert.equal(conflict.review,true)
  assert.equal(conflict.client,true)
  const missing = check({releases:[]})
  assert.equal(missing.review,null)
  assert.equal(missing.compatible,null)
  assert.equal(missing.cloud,true)
})

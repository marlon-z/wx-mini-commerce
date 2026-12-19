'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {inventory, compare} = require('../tools/release')
const root = path.join(__dirname,'..')
test('release manifest is reproducible and contains no environment settings or host paths', () => {
  const a=inventory(root)
  assert.deepEqual(a,inventory(root))
  assert.match(a.sha256,/^[0-9a-f]{64}$/)
  for(const key of Object.keys(a.files)) {
    assert.doesNotMatch(key,/\.env|\.pem$|\.key$|(?:^|\/)node_modules\//)
    if(!key.endsWith('.js'))continue
    const source=fs.readFileSync(path.join(root,key),'utf8')
    assert.doesNotMatch(source,/wx[a-f\d]{16}\b|adunit-[a-z0-9]{10,}|cloud\d-[a-z0-9]{12,}/i)
    for(const [,ref] of source.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)){
      const resolved=require.resolve(path.resolve(root,path.dirname(key),ref))
      assert.ok(resolved.startsWith(root+path.sep),key)
    }
  }
})
test('impact analysis distinguishes native code, shared settlement and package metadata',()=>{
  const before=inventory(root),after=structuredClone(before)
  after.files['modules/payment/verified-refunds.js']='changed'
  const receipt=compare(before,after)
  assert.equal(receipt.client,false)
  assert.deepEqual(receipt.server,['modules/payment/verified-refunds.js'])
  after.files['client/identifiers.js']='changed'
  const mixed=compare(before,after)
  assert.equal(mixed.client,true)
  assert.ok(mixed.server.includes('client/identifiers.js'))
  assert.equal(compare(before,before).changed.length,0)
})

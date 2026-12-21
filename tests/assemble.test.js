'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {collect,materialize,validate}=require('../tools/client-files')
test('application UI integrates with separate SDKs without leaking host configuration',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kit-ui-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const sdk=collect({standalone:false})
  const pure=collect({standalone:true})
  for(const route of ['admin/index','admin/studio/search','admin/studio/resources']){
    for(const suffix of ['js','json','wxss','wxml']){
      const file=route+'.'+suffix
      assert.ok(sdk.has(file),file)
      assert.equal(sdk.get(file),pure.get(file),file)
    }
  }
  assert.ok(!sdk.has('admin/application.js'))
  assert.ok(sdk.has('admin/studio/version.js'))
  assert.ok(sdk.has('pages/orders/index.wxml'))
  assert.ok(!sdk.has('app.js'))
  assert.ok(sdk.has('admin/commerce-sdk/index.js'))
  assert.ok(sdk.has('utils/commerce-sdk/index.js'))
  assert.ok(!sdk.has('utils/commerce-sdk/cashier.js'))
  const shared=path.join(root,'shared')
  fs.mkdirSync(shared)
  fs.symlinkSync(root,path.join(shared,'admin'))
  assert.throws(()=>materialize(shared,sdk))
  assert.equal(fs.existsSync(path.join(root,'studio')),false)
  const folder=path.join(root,'assembled')
  materialize(folder,pure)
  fs.writeFileSync(path.join(folder,'utils/commerce-sdk/build-info.js'),'module.exports={}')
  assert.ok(validate(folder).length>1)
  fs.unlinkSync(path.join(folder,'admin/studio/version.wxss'))
  assert.throws(()=>validate(folder),/version.wxss/)
})

'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {updateActions}=require('../modules/admin/commerce-update')
test('a verified local build without a matching published release is read-only and never reports latest',async()=>{
  const show=updateActions({
    actions:{'studio.version':{run:async()=>({})}},inScope:()=>false,guard:()=>{},validId:()=>true
  },[],()=>null)['studio.version']
  const ctx={actorId:'owner',ownerId:'owner',read:async()=>null,
    commerce:{version:'3.0.0',sha256:'b'.repeat(64),channel:'development'}}
  const result=await show.run(ctx,{kitVersion:'3.0.0'})
  assert.equal(result.update.level,'unknown')
  assert.equal(result.update.localBuild,true)
  assert.equal(result.update.canRequest,false)
  assert.equal(result.update.current,'3.0.0')
  assert.equal((await show.run(ctx,{kitVersion:'2.0.0'})).update.localBuild,undefined)
  ctx.read=async()=>({task:{state:'running'}})
  assert.equal((await show.run(ctx,{kitVersion:'3.0.0'})).update.localBuild,undefined)
})

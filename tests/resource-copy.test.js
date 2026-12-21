'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {collect,materialize}=require('../tools/client-files')

test('both resource rings show remaining quota in the current environment',()=>{
  const files=collect()
  for(const route of ['admin/index.wxml','admin/studio/resources.wxml']){
    const view=fs.readFileSync(files.get(route),'utf8')
    assert.match(view,/\{\{resources\.leftAngle\}\}deg/)
    assert.match(view,/\{\{resources\.leftPercent\}\}<\/text>\s*<text[^>]*>剩余<\/text>/)
    assert.doesNotMatch(view,/\{\{resources\.(percent|angle)\}\}/)
  }
  const detail=fs.readFileSync(files.get('admin/studio/resources.wxml'),'utf8')
  assert.match(detail,/>当前环境</)
  assert.match(detail,/MB.*GB/)
  assert.match(detail,/\{\{resources\.used\}\}/)
})

test('monthly calls match across pages and warning levels still depend on used quota',t=>{
  const app=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-resource-'))
  t.after(()=>fs.rmSync(app,{recursive:true,force:true}))
  materialize(app,collect({standalone:true}))
  const {viewResources}=require(path.join(app,'admin/studio/resource-view'))
  const now=Date.now()
  const sample=viewResources({used:10800,limit:40000,calls:0,databaseMB:1536,storageMB:512,fetchedAt:now},now)
  assert.equal(sample.leftPercent,'73%')
  assert.equal(sample.leftAngle,262.8)
  assert.equal(sample.left,'29200')
  assert.deepEqual(sample.brief.map(item=>item.value),['1.5 GB','512 MB','0'])
  assert.deepEqual(sample.brief[2],{name:'云函数调用',unit:'本月 · 次',value:'0',prefix:'本月'})
  assert.deepEqual(sample.brief[2],{...sample.counters[2],prefix:'本月'})
  for(const [used,left,tone] of [[0,100,'normal'],[75,25,'watch'],[90,10,'near'],[105,0,'near']]){
    const row=viewResources({used,limit:100,fetchedAt:now},now)
    assert.equal(row.tone,tone)
    assert.equal(row.leftPercent,left+'%')
    assert.equal(row.leftAngle,360*left/100)
  }
  const partial=viewResources({calls:42,fetchedAt:now-900001},now)
  assert.equal(partial.stale,true)
  assert.equal(partial.leftPercent,'—')
  assert.equal(partial.leftAngle,0)
  assert.equal(partial.tone,'empty')
  assert.equal(viewResources(null,now,true).ready,false)
})

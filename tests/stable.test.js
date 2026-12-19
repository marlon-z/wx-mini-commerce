'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {selectStable}=require('../tools/stable')
const release=(tag_name,patch={})=>({tag_name,draft:false,prerelease:false,published_at:'2026-01-08T05:20:00Z',...patch})
const plan=tag=>({after:{version:tag.slice(1)},decision:{level:'direct'}})
test('choose the newest compatible published release by numeric version',async()=>{
  const seen=[]
  const releases=[release('v1.6.0'),release('v2.0.0'),release('v1.10.0'),release('v8.0.0',{draft:true}),
    release('v9.0.0',{prerelease:true}),release('v7.0.0',{published_at:null}),release('v2.0.0-rc.1')]
  const result=await selectStable({current:'1.5.0',releases,plan(tag){
    seen.push(tag)
    return tag==='v2.0.0'?{after:{version:'2.0.0'},decision:{level:'blocked',reasons:['适配']}}:plan(tag)
  }})
  assert.deepEqual(seen,['v2.0.0','v1.10.0'])
  assert.equal(result.tag,'v1.10.0')
  assert.deepEqual(result.skipped,[{tag:'v2.0.0',reasons:['适配']}])
})
test('never downgrade or treat missing info and stale local pins as fresh releases',async()=>{
  const args={current:'1.4.0',releases:[release('v1.0.0')],plan}
  assert.equal((await selectStable(args)).tag,null)
  const releases=[release('v1.4.0')]
  assert.equal((await selectStable({...args,releases,plan:()=>({decision:{level:'current'},after:{version:'1.4.0'}})})).tag,'v1.4.0')
  await assert.rejects(selectStable({...args,releases,plan:()=>{throw Error('invalid digest')}}))
  await assert.rejects(selectStable({...args,releases,plan:()=>plan('v9.9.9')}))
  await assert.rejects(selectStable({...args,releases:releases.concat(releases)}))
})
test('a published but incompatible version requires explicit adaptation',async()=>{
  const result=await selectStable({current:'1.4.0',releases:[release('v2.0.0')],plan:()=>({after:{version:'2.0.0'},decision:{level:'blocked',reasons:['migration']}})})
  assert.equal(result.tag,null)
  assert.equal(result.skipped.length,1)
})

test('release evidence binds the exact commit and the content digest',()=>{
  const {verifyRelease}=require('../tools/stable')
  const meta={version:'1.5.0',sha256:'a'.repeat(64),commit:'d'.repeat(40)}
  const item=release('v1.5.0',{body:'commerce-commit: '+meta.commit+'\r\ncommerce-sha256: '+meta.sha256})
  assert.equal(verifyRelease(item,meta),true)
  for(const invalid of [{draft:true},{prerelease:true},{body:item.body+'\ncommerce-commit: '+meta.commit},
    {body:item.body.replace('ddd','eee')},{tag_name:'v1.5.1'},{body:''}]){
    assert.throws(()=>verifyRelease({...item,...invalid},meta))
  }
})

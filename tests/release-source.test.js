'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {choose,published,kitRepository}=require('../tools/ci/release-source')
const base={version:'1.5.0',commit:'a'.repeat(40),sha256:'b'.repeat(64)}
const version=v=>({...base,version:v})
const publication=pin=>({tag_name:'v'+pin.version,draft:false,prerelease:false,published_at:'2026-01-01',
  body:'commerce-commit: '+pin.commit+'\ncommerce-sha256: '+pin.sha256})
const releases=[publication(base),publication(version('1.6.0')),publication(version('1.7.0'))]
const plan=tag=>({after:version(tag.slice(1)),releases:[],decision:{level:tag==='v1.5.0'?'current':'direct'}})
test('stable choice verifies publication and installed hash, execute cannot switch to a newer version',async()=>{
  const check=await choose({base,releases,plan})
  assert.equal(check.tag,'v1.7.0')
  const run=await choose({base,releases,plan,target:'1.6.0'})
  assert.equal(run.tag,'v1.6.0')
  await assert.rejects(choose({base,releases,plan,target:'1.5.0'}))
  await assert.rejects(choose({base,releases,plan,target:'2.0.0'}))
  await assert.rejects(choose({base:{...base,sha256:'d'.repeat(64)},releases,plan}))
  const wrong=[...releases.slice(0,2),publication({...version('1.7.0'),commit:'c'.repeat(40)})]
  await assert.rejects(choose({base,releases:wrong,plan}))
  const skipped=await choose({base,releases,plan:tag=>tag==='v1.7.0'?{...plan(tag),decision:{level:'blocked',reasons:['适配']}}:plan(tag)})
  assert.equal(skipped.tag,'v1.6.0')
  assert.equal(skipped.skipped[0].tag,'v1.7.0')
})
test('catalog fetch uses only GitHub, rejects redirect and accepts no foreign repository URL',async()=>{
  assert.equal(kitRepository('https://github.com/owner/kit.git'),'owner/kit')
  for(const url of ['https://example.org/go','https://github.com/owner/../../user','https://github.com/owner/kit?x=y']) assert.throws(()=>kitRepository(url))
  let requests=0
  const data=await published('owner/kit','test',async(url,opts)=>{
    requests++
    assert.equal(url,'https://api.github.com/repos/owner/kit/releases?per_page=100&page=1')
    assert.equal(opts.redirect,'error')
    return {ok:true,json:async()=>releases}
  })
  assert.equal(requests,1)
  assert.deepEqual(data,releases)
})
test('workflow is opt-in, two isolated jobs, pinned actions, no event input injected into shell',()=>{
  const fs=require('node:fs')
  const workflow=fs.readFileSync(require.resolve('../tools/ci/commerce-upgrade.yml'),'utf8')
  const [build,deploy]=workflow.split('\n  release:\n')
  assert.match(build,/^  workflow_dispatch:$/m)
  assert.doesNotMatch(build,/\b(?:push|pull_request|pull_request_target|schedule):|TENCENTCLOUD_|teleprompter/)
  assert.match(deploy,/needs: build/)
  assert.match(build,/environment: commerce-build-/)
  assert.match(deploy,/environment: commerce-release-/)
  assert.doesNotMatch(deploy,/commerce-remote-build|scripts\/build\.js|node --test/)
  assert.equal((workflow.match(/persist-credentials: false/g)||[]).length,2)
  assert.equal((workflow.match(/github.event.repository.default_branch/g)||[]).length,3)
  for(const line of workflow.split('\n')){
    if(line.includes('uses:'))assert.match(line,/@[a-f0-9]{40}$/)
    if(line.includes('inputs.'))assert.match(line,/^\s*(?:[A-Z_]+|if|group|environment): /)
  }
})

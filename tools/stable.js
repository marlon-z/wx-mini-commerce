'use strict'
const assert=require('node:assert/strict')
const {compareVersions}=require('../modules/admin/update-policy')
const numeric=/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

// Authentication, repository identity and release digest checks are the
// responsibility of the caller. Never skip a failed source verification.
function publishedTags(releases) {
  assert.ok(Array.isArray(releases),'Invalid release list')
  const tags=new Set()
  for(const r of releases) {
    if(!r||r.draft!==false||r.prerelease!==false||typeof r.tag_name!=='string'||
       !numeric.test(r.tag_name)||!Number.isFinite(Date.parse(r.published_at)))continue
    assert.ok(!tags.has(r.tag_name),'Duplicate release tag')
    tags.add(r.tag_name)
  }
  return [...tags].sort((a,b)=>compareVersions(b.slice(1),a.slice(1)))
}
async function selectStable({current,releases,plan}){
  const skipped=[]
  for(const tag of publishedTags(releases)){
    const direction=compareVersions(tag.slice(1),current)
    if(direction<0)break
    const candidate=await plan(tag)
    assert.equal(candidate.after.version,tag.slice(1),'Release differs from tag')
    const {decision}=candidate
    if(decision.level==='blocked'){
      skipped.push({tag,reasons:decision.reasons})
      continue
    }
    assert.ok(direction===0?decision.level==='current':['direct','review'].includes(decision.level),
      'Release has no trustworthy upgrade decision')
    return {tag,plan:candidate,decision,skipped}
  }
  return {tag:null,skipped}
}
function verifyRelease(release,identity){
  assert.equal(publishedTags([release])[0],'v'+identity.version,'Not a published stable release')
  assert.match(identity.sha256,/^[0-9a-f]{64}$/)
  assert.match(identity.commit,/^[0-9a-f]{40}$/)
  const body=String(release.body||'').split(/\r?\n/)
  for(const key of ['commit','sha256']){
    const prefix='commerce-'+key+': '
    assert.deepEqual(body.filter(s=>s.startsWith(prefix)),[prefix+identity[key]],'Unconfirmed release '+key)
  }
  return true
}
module.exports={publishedTags,selectStable,verifyRelease}

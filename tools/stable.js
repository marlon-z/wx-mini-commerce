'use strict'
const assert=require('node:assert/strict')
const {compareVersions}=require('../modules/admin/update-policy')
const {publishedTags,releaseIdentity}=require('../modules/admin/release-record')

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
  const record=releaseIdentity(release)
  for(const key of ['commit','sha256']){
    assert.equal(record[key],identity[key],'Unconfirmed release '+key)
  }
  return true
}
module.exports={publishedTags,selectStable,verifyRelease}

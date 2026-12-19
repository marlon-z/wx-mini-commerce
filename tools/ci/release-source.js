'use strict'

const assert=require('node:assert/strict')
const {selectStable,verifyRelease}=require('../stable')
const {compareVersions}=require('../../modules/admin/update-policy')

function kitRepository(value){
  const match=/^https:\/\/github\.com\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)\.git$/.exec(value)
  assert.ok(match&&!match[1].includes('..'),'Unexpected kit remote')
  return match[1]
}

// Fetch release metadata independently of Git tags, in the read-only job.
// Never pass an access token to candidate build or test processes.
async function published(repo,token,send=globalThis.fetch){
  assert.equal(kitRepository('https://github.com/'+repo+'.git'),repo)
  assert.ok(token&&!/\s/.test(token))
  const rows=[]
  for(let page=1;page<=20;page++){
    const url='https://api.github.com/repos/'+repo+'/releases?per_page=100&page='+page
    const result=await send(url,{headers:{Authorization:'Bearer '+token,
      Accept:'application/vnd.github+json','User-Agent':'wx-mini-commerce','X-GitHub-Api-Version':'2022-11-28'},
      signal:AbortSignal.timeout(15000),redirect:'error'})
    assert.ok(result.ok)
    const list=await result.json()
    assert.ok(Array.isArray(list))
    rows.push(...list)
    if(list.length<100)return rows
  }
  throw Error('Incomplete release catalog')
}

async function choose({base,releases,plan,target}){
  const byTag=new Map(releases.filter(r=>r.draft===false&&r.prerelease===false).map(r=>[r.tag_name,r]))
  verifyRelease(byTag.get('v'+base.version),base)
  if(target)assert.ok(compareVersions(target,base.version)>0)
  const chosen=await selectStable({current:base.version,
    releases:target?releases.filter(r=>r.tag_name==='v'+target):releases,
    plan:async tag=>{
      const candidate=await plan(tag)
      verifyRelease(byTag.get(tag),candidate.after)
      return candidate
    }})
  assert.ok(chosen.tag&&(!target||chosen.tag==='v'+target),'No verified compatible release')
  return chosen
}
module.exports={kitRepository,published,choose}

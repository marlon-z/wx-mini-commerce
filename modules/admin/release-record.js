'use strict'
const {compareVersions}=require('./update-policy')
const numeric=/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

// Both the build tools and the read-only owner check use the same channel.
function publishedTags(releases) {
  if(!Array.isArray(releases))throw Error('Invalid release list')
  const tags=new Set()
  for(const r of releases) {
    if(!r||r.draft!==false||r.prerelease!==false||typeof r.tag_name!=='string'||
       !numeric.test(r.tag_name)||!Number.isFinite(Date.parse(r.published_at)))continue
    if(tags.has(r.tag_name))throw Error('Duplicate release tag')
    tags.add(r.tag_name)
  }
  return [...tags].sort((a,b)=>compareVersions(b.slice(1),a.slice(1)))
}

function releaseIdentity(release){
  const lines=String(release.body||'').split(/\r?\n/)
  function field(key,pattern){
    const prefix='commerce-'+key+': '
    const matches=lines.filter(line=>line.startsWith(prefix))
    const value=matches[0]?.slice(prefix.length)
    if(matches.length!==1||!pattern.test(value))throw Error('Unconfirmed release '+key)
    return value
  }
  return {commit:field('commit',/^[a-f0-9]{40}$/),sha256:field('sha256',/^[a-f0-9]{64}$/)}
}
module.exports={publishedTags,releaseIdentity}

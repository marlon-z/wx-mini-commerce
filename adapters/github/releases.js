'use strict'

const repository='marlon-z/wx-mini-commerce'
const base='https://api.github.com/repos/'+repository
const publicUrl='https://github.com/'+repository+'/releases/tag/'

// Always construct each URL locally, including the next page. The host Actions
// credential is for a different repository and never enters this adapter.
function releaseSource(token,send=globalThis.fetch,signal=AbortSignal.timeout(6500)) {
  async function get(path,accept) {
    const headers={Accept:accept,'User-Agent':'wx-mini-commerce','X-GitHub-Api-Version':'2022-11-28'}
    if(token)headers.Authorization='Bearer '+token
    const response=await send(base+path,{headers,signal,redirect:'error'})
    if(!response.ok){
      const limited=response.status===429 || response.headers?.get('x-ratelimit-remaining')==='0'
      if(!limited && ([401,403].includes(response.status) ||
          (response.status===404 && path.startsWith('/releases?'))))throw new AccessError()
      throw Error('RELEASE_UNAVAILABLE')
    }
    return response.json()
  }
  async function releases(){
    const rows=[]
    for(let page=1;page<=4;page++){
      const data=await get('/releases?per_page=100&page='+page,'application/vnd.github+json')
      if(!Array.isArray(data)||data.length>100)throw Error('INVALID_CATALOG')
      for(const row of data) {
        // Unpublished drafts can have temporary URLs before a tag exists.
        if(row?.draft===true||row?.prerelease===true)continue
        if(row?.html_url!==publicUrl+row?.tag_name)throw Error('WRONG_REPOSITORY')
        rows.push(row)
      }
      if(data.length<100)return rows
    }
    throw Error('INCOMPLETE_CATALOG')
  }
  function manifest(commit){
    if(!/^[a-f0-9]{40}$/.test(commit))throw Error('INVALID_COMMIT')
    return get('/contents/release.json?ref='+commit,'application/vnd.github.raw+json')
  }
  return {releases,manifest}
}
class AccessError extends Error {}
// The Pages origin receives no credentials, dynamic parameters or identifiers.
async function readPages(send=globalThis.fetch){
  const url='https://marlon-z.github.io/wx-mini-commerce/latest.json'
  const response=await send(url,{headers:{Accept:'application/json'},credentials:'omit',
    redirect:'error',signal:AbortSignal.timeout(2300)})
  const max=512*1024
  if(response.status!==200 || response.redirected || !response.body ||
     Number(response.headers.get('content-length'))>max)throw Error('PAGE_UNAVAILABLE')
  const chunks=[]
  let length=0
  for await(const chunk of response.body){
    length+=chunk.length
    if(length>max)throw Error('PAGE_TOO_LARGE')
    chunks.push(chunk)
  }
  const doc=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if(doc?.repository!==repository || doc.schema!==1)throw Error('INVALID_PAGE')
  return doc
}
module.exports={releaseSource,AccessError,readPages}

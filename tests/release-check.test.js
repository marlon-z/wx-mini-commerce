'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createAccess}=require('../modules/admin/admin-access')
const {updateActions}=require('../modules/admin/commerce-update')
const {createReleaseCheck}=require('../modules/admin/release-check')

const repo='marlon-z/wx-mini-commerce'
const root='https://api.github.com/repos/'+repo
const actor='e'.repeat(32)
const ver=n=>'2.0.'+n
const base=n=>({version:ver(n),commit:n.toString(16).padStart(40,'b'),sha256:n.toString(16).padStart(64,'a')})
function published(n,extra={}){
  const {version,commit,sha256}=base(n)
  return {tag_name:'v'+version,published_at:'2026-12-21T00:00:00Z',draft:false,prerelease:false,
    html_url:'https://github.com/'+repo+'/releases/tag/v'+version,
    body:'commerce-commit: '+commit+'\ncommerce-sha256: '+sha256,...extra}
}
const manifest=(n,extra={})=>({version:ver(n),minimum:ver(0),notes:['优化'],client:true,review:true,
  compatible:true,cloud:n>1,cloudOnly:false,rollback:true,migration:false,...extra})
function setup({rows=[published(0),published(1),published(2)],server=2,send,pages,ci=false,token='private-read'}={}){
  const calls=[],hits=[]
  const env={COMMERCE_RELEASE_TOKEN:token,COMMERCE_GITHUB_TOKEN:'unrelated-actions-token'}
  const ctx={role:'owner',ownerId:actor,actorId:actor,scope:'live',appid:'app',now:1797878400000,
    commerce:base(server),fail:(code,message)=>{throw Object.assign(Error(message),{code})},
    read:async(_,id)=>id==='commerce_update'?ctx.plan:null}
  const check=createReleaseCheck({env,now:()=>ctx.now,send:async(url,opts)=>{
    if(url.startsWith('https://marlon-z.github.io/')){
      hits.push({url,opts})
      return pages?pages(url,opts):new Response(null,{status:503})
    }
    calls.push({url,opts})
    if(send)return send(url,opts)
    const data=url.includes('/contents/')?manifest(parseInt(url.slice(-1),16)):rows
    return Response.json(data)
  }})
  const actions=updateActions(createAccess({services:['admin']}),['admin'],()=>ci?()=>assert.fail('dispatch'):null,check)
  const run=(n=2,extra={checkRelease:true})=>actions['studio.version'].run(ctx,{kitVersion:ver(n),envVersion:'develop',...extra})
  return {run,calls,hits,ctx,env}
}

test('only an explicit owner check reads GitHub, without a CI grant, plan or configuration change',async()=>{
  const f=setup()
  const opened=await f.run(2,{})
  assert.equal(opened.catalog.state,'idle')
  assert.equal(f.calls.length,0)
  const [one,two]=await Promise.all([f.run(),f.run()])
  assert.deepEqual(one,two)
  assert.equal(one.catalog.state,'current')
  assert.equal(one.catalog.current,'2.0.2')
  assert.equal(one.catalog.target,'2.0.2')
  assert.equal(one.catalog.checkedAt,f.ctx.now)
  assert.equal(one.update.canRequest,false)
  assert.doesNotMatch(JSON.stringify(one),/private-read|unrelated-actions-token|commerce-commit/)
  assert.equal(f.calls.length,1)
  const {url,opts}=f.calls[0]
  assert.equal(url,root+'/releases?per_page=100&page=1')
  assert.equal(opts.headers.Authorization,'Bearer private-read')
  assert.equal(opts.redirect,'error')
  assert.ok(opts.signal)
  assert.equal((await f.run(2,{})).catalog.checkedAt,one.catalog.checkedAt)
  f.ctx.now+=299999
  assert.equal((await f.run()).catalog.checkedAt,one.catalog.checkedAt)
  f.ctx.now++
  assert.equal((await f.run(2,{})).catalog.state,'idle')
  assert.equal(f.calls.length,1)
  assert.equal((await f.run()).catalog.checkedAt,f.ctx.now)
  assert.equal(f.calls.length,2)
  f.env.COMMERCE_RELEASE_TOKEN=''
  await f.run()
  assert.equal(f.calls.length,3)
  assert.equal(f.calls[2].opts.headers.Authorization,undefined)
})

test('permission, source and network boundaries hold even with a cached result',async()=>{
  const f=setup()
  await f.run()
  f.ctx.role='operator'
  await assert.rejects(f.run(),{code:'FORBIDDEN'})
  f.ctx.role='owner'
  f.ctx.actorId='0'.repeat(32)
  await assert.rejects(f.run(),{code:'FORBIDDEN'})
  f.ctx.actorId=actor
  for(const extra of [{url:'other'},{token:'x'},{repo:'other/kit'},{kitVersion:'../../tag'},{checkRelease:'yes'}]){
    await assert.rejects(f.run(2,{checkRelease:true,...extra}),{code:'BAD_REQUEST'})
  }
  assert.equal(f.calls.length,1)
  const ci=setup({ci:true})
  const existing=await ci.run()
  assert.equal(existing.update.remote,true)
  assert.equal(existing.catalog,undefined)
  assert.equal(ci.calls.length,0)
})

test('compare client and deployed versions independently, including the 2.0.1 client-only release',async()=>{
  const old=setup({server:0,rows:[published(1),published(0)]})
  assert.equal((await old.run(1)).catalog.state,'current')
  for(const [server,client,cloud,review] of [[0,0,true,true],[1,2,true,false],[2,1,false,true],[0,1,true,true]]){
    const f=setup({server})
    const {catalog,update}=await f.run(client)
    assert.equal(catalog.state,'available')
    assert.equal(catalog.target,ver(2))
    assert.equal(catalog.cloud,cloud)
    assert.equal(catalog.review,review)
    assert.equal(catalog.client,review)
    assert.equal(update.canRequest,false)
    assert.equal(catalog.planId,undefined)
    assert.ok(f.calls.some(c=>c.url===root+'/contents/release.json?ref='+base(2).commit))
  }
})

test('select numeric stable tags only, with complete pagination and no forwarded pagination URL',async()=>{
  const page1=Array(100).fill(published(12,{draft:true,html_url:'https://github.com/'+repo+'/releases/untagged/temporary'}))
  const page2=[published(9),published(10),published(11,{prerelease:true}),published(15,{tag_name:'v2.0.15-rc.1',html_url:'https://github.com/'+repo+'/releases/tag/v2.0.15-rc.1'})]
  const f=setup({server:9,send:async(url)=>Response.json(url.endsWith('page=1')?page1:url.endsWith('page=2')?page2:manifest(10))})
  const result=(await f.run(9)).catalog
  assert.equal(result.target,ver(10))
  assert.equal(result.state,'available')
  assert.equal(f.calls.length,3)
})

test('missing access, rate limits, timeouts, incomplete catalogs and inconsistent pins cannot claim latest',async()=>{
  for(const [status,pattern] of [[401,/授权/],[403,/权限|授权/],[404,/授权/],[429,/稍后/],[503,/稍后/]]){
    const f=setup({send:async()=>new Response('private-read',{status})})
    const info=(await f.run()).catalog
    assert.equal(info.state,'error')
    assert.match(info.reason,pattern)
    assert.doesNotMatch(JSON.stringify(info),/private-read/)
  }
  for(const rows of [[],[published(2,{body:''})],[published(2),published(2)],[published(2,{html_url:'https://example.org'})],
    [published(2,{body:published(2).body.replace('aaa','fff')})],[published(1)],Array(100).fill(published(2,{draft:true}))]){
    const info=(await setup({rows}).run()).catalog
    assert.ok(['unverified','error'].includes(info.state))
  }
  const timeout=await setup({send:async()=>{throw new DOMException('no response','TimeoutError')}}).run()
  assert.equal(timeout.catalog.state,'error')
  assert.match(timeout.catalog.reason,/超时/)
  let fail=false
  const f=setup({send:async()=>{if(fail)throw Error('private-read');return Response.json([published(2)])}})
  assert.equal((await f.run()).catalog.state,'current')
  fail=true
  f.ctx.now+=300001
  const error=(await f.run()).catalog
  assert.equal(error.state,'error')
  assert.doesNotMatch(JSON.stringify(error),/private-read/)
  assert.equal(error.checkedAt,undefined)
})

test('incompatible releases and missing manifests never authorize or claim a safe upgrade',async()=>{
  for(const extra of [{compatible:false},{migration:true},{rollback:false},{minimum:'2.0.1'},{version:'bad'}]){
    const f=setup({server:0,send:async url=>Response.json(url.includes('/contents/')?
      url.endsWith(base(2).commit)?manifest(2,extra):manifest(1):[published(0),published(1),published(2)])})
    const {update,catalog}=await f.run(0)
    assert.equal(catalog.state,'unverified')
    assert.equal(update.canRequest,false)
    assert.ok(catalog.reason)
  }
})

test('a fully deployed cloud-only release does not require an unchanged client to be resubmitted',async()=>{
  const f=setup({send:async url=>Response.json(url.includes('/contents/')?
    manifest(2,{client:false,review:false,cloudOnly:true}):[published(1),published(2)])})
  assert.deepEqual((await f.run(1)).catalog,{current:'2.0.1',server:'2.0.2',target:'2.0.2',
    checkedAt:f.ctx.now,cloud:false,client:false,review:false,state:'current'})
})

test('the real gateway accepts old clients and owner reads with writes disabled, without a deployment record',async t=>{
  const {instance}=require('../examples/standard')
  const names=require('..').collectionsFor('live')
  const {admin,app,client,db}=instance({commerce:base(3),writable:()=>false})
  const old={kitVersion:'2.0.1',envVersion:'release'}
  const request={kitVersion:'2.0.2',checkRelease:true}
  const before=structuredClone(db.data.get(names.configs))
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(file()))
  const previous=await admin('studio.version',old)
  assert.equal(previous.ok,true)
  assert.ok(Array.isArray(previous.data.functions))
  assert.equal(previous.data.update.canRequest,false)
  assert.equal((await app.admin({action:'studio.version',payload:request,requestId:'release-buyer-01'},client)).ok,false)
  assert.equal(fetch.mock.callCount(),0)
  const checked=await admin('studio.version',request)
  assert.equal(checked.ok,true)
  assert.equal(checked.data.catalog.state,'current')
  assert.equal(checked.data.catalog.target,'2.0.3')
  assert.equal(checked.data.catalog.current,'2.0.2')
  assert.equal(fetch.mock.callCount(),1)
  assert.equal(checked.profile.permissions.includes('studio.update'),false)
  assert.deepEqual(db.data.get(names.configs),before)
})

const pagesURL='https://marlon-z.github.io/wx-mini-commerce/latest.json'
function file(){
  return {schema:1,repository:repo,version:ver(3),releases:[3,2,1,0].map(n=>({
    ...base(n),publishedAt:'2026-12-22T00:00:00Z',
    release:manifest(n,n===0?{minimum:'1.6.0'}:n===3?{client:false,review:false,cloudOnly:true}:{})
  }))}
}
test('Pages is anonymous even with a token, one file handles client-only, cloud-only and multi-step comparisons',async()=>{
  for(const [server,client,state,cloud,review] of [[3,2,'current',false,false],[2,2,'available',true,false],[0,1,'available',true,true],[3,3,'current',false,false]]){
    const f=setup({server,pages:async()=>Response.json(file())})
    await f.run(client,{})
    assert.equal(f.hits.length,0)
    const [a,b]=await Promise.all([f.run(client),f.run(client)])
    assert.deepEqual(a,b)
    assert.equal(a.catalog.state,state)
    assert.equal(a.catalog.target,ver(3))
    assert.equal(!!a.catalog.cloud,cloud)
    assert.equal(!!a.catalog.review,review)
    assert.equal(a.update.canRequest,false)
    await f.run(client)
    assert.equal(f.calls.length,0)
    assert.equal(f.hits.length,1)
    const {url,opts}=f.hits[0]
    assert.equal(url,pagesURL)
    assert.equal(opts.redirect,'error')
    assert.equal(opts.credentials,'omit')
    assert.ok(opts.signal)
    assert.equal(new Headers(opts.headers).get('authorization'),null)
    assert.doesNotMatch(JSON.stringify(opts),/private-read|unrelated-actions-token/)
  }
})
test('Pages failure, stale data, redirects and bad evidence fall back to official API only',async()=>{
  const malformed=mutate=>async()=>{const value=file(); mutate(value);return Response.json(value)}
  for(const pages of [
    async()=>{throw new DOMException('timeout','TimeoutError')},
    async()=>new Response(null,{status:429}),async()=>new Response('invalid'),
    async()=>Response.redirect('https://example.org/'),
    async()=>Response.json(file(),{headers:{'content-length':'10000000'}}),
    malformed(v=>v.repository='other/repo'),malformed(v=>v.version='1.0.0'),
    malformed(v=>v.schema=2),malformed(v=>v.releases.splice(1,1)),
    malformed(v=>v.releases[1].commit='1'.repeat(40)),malformed(v=>v.releases[0].release.review=true),
    malformed(v=>v.releases[0].sha256='bad'),malformed(v=>v.releases.push(v.releases[0]))
  ]){
    const f=setup({pages})
    const {catalog}=await f.run()
    assert.equal(catalog.state,'current')
    assert.equal(catalog.target,ver(2))
    assert.equal(f.hits.length,1)
    assert.equal(f.calls.length,1)
    assert.ok(f.calls[0].url.startsWith(root+'/releases?'))
  }
})
test('an incompatible official release stays blocked with no REST retry',async()=>{
  const data=file()
  data.releases[0].release.compatible=false
  const f=setup({pages:async()=>Response.json(data)})
  assert.equal((await f.run()).catalog.state,'unverified')
  assert.equal(f.calls.length,0)
})
test('a missing intermediate patch cannot hide an earlier client review requirement',async()=>{
  const partial=file()
  partial.releases.splice(1,1)
  const pages=async()=>Response.json(partial)
  const complete=setup({server:1,pages,send:async url=>Response.json(url.includes('/contents/')?
    url.endsWith(base(3).commit)?manifest(3,{client:false,review:false,cloudOnly:true}):manifest(2):
    [published(3),published(2),published(1)])})
  const restored=(await complete.run(1)).catalog
  assert.equal(restored.state,'available')
  assert.equal(restored.review,true)
  const missing=setup({server:1,pages,rows:[published(3),published(1)]})
  assert.equal((await missing.run(1)).catalog.state,'unverified')
})

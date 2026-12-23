'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {collect,materialize,validate,buildInfo}=require('../tools/client-files')

function assemble(t,kitVersion='1.0.0'){
  const dest=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-ui-'))
  t.after(()=>fs.rmSync(dest,{recursive:true,force:true}))
  materialize(dest,collect({standalone:true}))
  fs.writeFileSync(path.join(dest,buildInfo),'module.exports='+JSON.stringify({build:'1.0.0',kitVersion}))
  validate(dest)
  return dest
}

function preview(t,{envVersion='develop',live=false,wx={},scene=1001,kitVersion}={}){
  const dir=assemble(t,kitVersion)
  if(live)fs.writeFileSync(path.join(dir,'utils/commerce-target.js'),"module.exports={mode:'live',env:'offline',cloudName:'commerce'}")
  let app,registered
  global.App=a=>{app=a}
  global.Page=p=>{registered=p}
  let requests=0
  global.wx={getAccountInfoSync:()=>({miniProgram:{envVersion}}),cloud:{init(){requests++},callFunction(){requests++;throw Error('network blocked')}},hideShareMenu(){},showToast(){},pageScrollTo(){},getEnterOptionsSync:()=>({scene}),...wx}
  t.after(()=>{delete global.App;delete global.Page;delete global.wx})
  require(path.join(dir,'app.js'))
  app.onLaunch({scene})
  const load=(route,params={})=>{
    delete require.cache[require.resolve(path.join(dir,route))]
    registered=null
    require(path.join(dir,route))
    assert.ok(registered,route)
    const page={...registered,data:JSON.parse(JSON.stringify(registered.data)),setData(v,then){Object.assign(this.data,v);if(then)then()}}
    if(page.onLoad)page.onLoad(params)
    return page
  }
  return {dir,load,requests:()=>requests}
}

test('standalone screens have routable templates, styles and controllers without a product checkout',t=>{
  const {dir,load,requests}=preview(t)
  const cfg=require(path.join(dir,'app.json'))
  const pages=[...cfg.pages,...cfg.subpackages.flatMap(pkg=>pkg.pages.map(route=>pkg.root+'/'+route))]
  assert.ok(pages.includes('pages/orders/index')&&pages.includes('admin/commerce/index'))
  for(const route of pages){
    for(const ext of ['.js','.json','.wxss','.wxml'])assert.ok(fs.existsSync(path.join(dir,route+ext)),route+ext)
    load(route)
  }
  for(const name of fs.readdirSync(dir,{recursive:true})){
    if(!/\.(js|wxml|wxss|json)$/.test(name))continue
    const source=fs.readFileSync(path.join(dir,name),'utf8')
    assert.doesNotMatch(source,/提词器|跟读|好友体验卡|语音额度|活动中心|teleprompter|adunit-|wx[0-9a-f]{16}/i,name)
    for(const [,ref] of source.matchAll(/(?:<include src=|<import src=|@import )"([^"]+)"/g)){
      const file=ref.startsWith('/')?path.join(dir,ref.slice(1)):path.join(dir,path.dirname(name),ref)
      assert.ok(fs.existsSync(file),name+' → '+ref)
    }
  }
  assert.equal(requests(),0)
})

test('the preview is read-only, hides private content on exit and never exposes a live operation',async t=>{
  const {dir,load,requests}=preview(t)
  const home=load('pages/index/index')
  await home.onShow()
  assert.equal(home.data.canManage,true)
  assert.equal(home.data.devMode,true)
  assert.equal(home.onShareTimeline,undefined)
  assert.deepEqual(home.data.cards,[])
  await home.purchase()
  const routes=['admin/index','admin/studio/search','admin/studio/resources','admin/studio/more',
    'admin/studio/team','admin/studio/audit','admin/studio/version']
  for(const route of routes){
    const page=load(route)
    await page.onShow()
    assert.equal(page.data.locked,false,route+': '+page.data.gateError)
    assert.equal(page.data.error,'',route)
    if(route==='admin/index'){
      assert.equal(page.data.readyData,true)
      assert.equal(page.data.canSearch,true)
      assert.deepEqual(page.data.extras,[])
      assert.ok(page.data.links.every(link=>link.id!=='rights'))
    }
    if(route==='admin/studio/resources')assert.equal(page.data.resources.ready,false)
    if(route==='admin/studio/version'){
      page.toggleGuide()
      assert.ok(page.data.aiOpen&&page.data.aiText)
      page.selectGuide({currentTarget:{dataset:{id:'install'}}})
      let copied
      global.wx.setClipboardData=({data,success})=>{copied=data; success()}
      await page.copyGuide()
      assert.equal(copied,require('../ui/shared/admin/studio/install-text').instruction)
      assert.equal(copied,page.data.aiText)
    }
    page.onHide()
    assert.equal(page.data.locked,true)
    page.onUnload()
  }
  for(const section of ['orders','products','members','refunds']){
    const page=load('admin/commerce/index',{section})
    await page.onShow()
    assert.equal(page.data.shield,false,page.data.error)
    assert.equal(page.data.section,section)
    assert.ok(!page.data.error,page.data.error)
    page.onHide()
    assert.equal(page.data.shield,true)
    page.onUnload()
  }
  const orders=load('pages/orders/index')
  await orders.onShow()
  assert.ok(!orders.data.error,orders.data.error)
  assert.equal(orders.onShareAppMessage,undefined)
  orders.onUnload()
  const api=require(path.join(dir,'admin/api'))
  await assert.rejects(api.write('staff.assign'),/权限/)
  const {invoke}=require(path.join(dir,'utils/cloud-target')).target()
  assert.equal((await invoke('admin',{action:'staff.assign'})).ok,false)
  assert.ok((await invoke('order',{action:'createOrder'})).error)
  assert.equal(requests(),0)
})

test('shared workbench respects host capabilities, carries date filters and reuses an authorized usage sample',async t=>{
  const routes=[],calls=[]
  const now=Date.now(),from=now-7*86400000
  const profile={actorId:'local-owner',role:'owner',dev:false,permissions:[
    'studio.overview','studio.search','ops.health','finance.report','orders.list','members.list','members.detail']}
  const summary={from,to:now,asOf:now,failed:[],money:{gross:1200,refunds:100,net:1100,payers:1},
    members:{active:4,newMembers:2,expiring:1}}
  const sample={asOf:now,resources:{used:50,limit:200,calls:1500,fetchedAt:now}}
  const {dir,load}=preview(t,{live:true,wx:{
    navigateTo:({url})=>routes.push(url),
    cloud:{init(){},async callFunction({data:{action}}){
      calls.push(action)
      const data=action==='studio.overview'?summary:action==='ops.health'?sample:{}
      return {result:{ok:true,profile,data}}
    }}
  }})
  const page=load('admin/index')
  await page.onShow()
  assert.equal(page.data.figures[2].value,'11.00')
  assert.deepEqual(page.data.members.map(x=>x.filter),['active','new','expiring'])
  assert.equal(page.data.resources.leftPercent,'75%')
  assert.equal(page.data.extras.length,0)
  assert.deepEqual(calls.sort(),['ops.health','profile','studio.overview'])
  const jump=id=>page.jump({currentTarget:{dataset:{id}}})
  jump('search')
  const {take}=require(path.join(dir,'admin/studio/handoff'))
  assert.deepEqual(take({ticket:routes[0].split('ticket=')[1]}),{from,to:now})
  jump('health')
  assert.equal(routes[1],'/admin/studio/resources')
  const detail=load('admin/studio/resources')
  await detail.onShow()
  assert.equal(detail.data.resources.counters[2].value,'1500')
  assert.equal(calls.filter(v=>v==='ops.health').length,1)
  await detail.retry()
  assert.equal(calls.filter(v=>v==='ops.health').length,2)
  detail.onHide()
  page.onHide()
  profile.permissions=['studio.overview']
  await detail.onShow()
  assert.equal(detail.data.locked,true)
  assert.equal(detail.data.resources,null)
  await page.onShow()
  assert.equal(page.data.canMonitor,false)
  assert.equal(page.data.resources,null)
  assert.equal(page.data.canSearch,false)
  assert.equal(calls.filter(v=>v==='ops.health').length,2)
})

test('an unconfigured release cannot enter an offline owner session or override the target by URL',async t=>{
  const {load,requests}=preview(t,{envVersion:'release'})
  const spoof={env:'replace',mode:'live',role:'owner'}
  const home=load('pages/index/index',spoof)
  await home.onShow()
  assert.equal(home.data.canManage,false)
  const admin=load('admin/index',spoof)
  await admin.onShow()
  assert.equal(admin.data.locked,true)
  assert.equal(requests(),0)
})

test('timeline rendering never requests an identity or private content, even when a host is configured',async t=>{
  const {load,requests}=preview(t,{live:true,scene:1154})
  const home=load('pages/index/index')
  const orders=load('pages/orders/index')
  await home.onShow()
  await orders.onShow()
  assert.equal(orders.data.timelinePreview,true)
  assert.equal(orders.onShareAppMessage().path,'/pages/index/index')
  const admin=load('admin/index')
  await admin.onShow()
  assert.equal(admin.data.locked,true)
  assert.equal(requests(),0)
})

// The actual cloud handlers run against an in-memory store. No network API
// exists in this fixture. The native cashier is replaced at the wx boundary.
function connected(t,customize={}){
  const {instance}=require('../examples/standard')
  const fixture=instance(customize)
  const {app,provider,client,callback}=fixture
  const calls=[],orders=[],prompts=[],navigation=[],copies=[],paid=[],sessions=[],cache=new Map()
  let actor=client
  const wx={
    cloud:{
      init(config){sessions.push(config)},
      async callFunction({name,data,config}){
        assert.equal(name,'commerce')
        assert.equal(config.env,'offline')
        const {service,...event}=data
        calls.push(service+'.'+event.action)
        const result=await app[service](event,actor)
        if(event.action==='createOrder')orders.push(result)
        return {result}
      }
    },
    getDeviceInfo:()=>({platform:'android'}),
    getStorageSync:key=>cache.get(key)||'',
    setStorageSync:(key,data)=>cache.set(key,data),
    removeStorageSync:key=>cache.delete(key),
    showModal:data=>prompts.push(data),
    setClipboardData:({data,success})=>{copies.push(data);if(success)success()},
    navigateTo:({url})=>navigation.push(url),
    login:({success})=>success({code:'offline-login'}),
    requestVirtualPayment(options){
      const {orderId,tradeId}=orders.at(-1)
      const receipt=provider.accept({...options,orderId,tradeId})
      paid.push(receipt)
      app.payment(provider.delivery(receipt),callback).then(r=>r.ErrCode===0?options.success():options.fail({}))
    }
  }
  const ctx=preview(t,{live:true,wx})
  return {...ctx,...fixture,calls,orders,prompts,navigation,copies,paid,sessions,as:next=>{actor=next}}
}

test('storefront loads the actual catalog, confirms once, displays the entitlement, then follows a refund',async t=>{
  const {load,app,client,provider,callback,paid,prompts,copies,calls,sessions}=connected(t)
  const home=load('pages/index/index')
  await home.onShow()
  assert.equal(home.data.canManage,false)
  assert.equal(home.data.devMode,false)
  assert.equal(home.data.issue,'')
  assert.equal(home.data.selected,'month')
  assert.equal(home.data.active,false)
  await home.identity()
  assert.equal(prompts[0].content,client.OPENID)
  assert.ok(!JSON.stringify(home.data).includes(client.OPENID))
  prompts[0].success({confirm:true})
  assert.deepEqual(copies,[client.OPENID])
  const click=home.purchase()
  await home.purchase()
  assert.ok(home.data.paymentDialog)
  const token=home.data.paymentDialog.token
  home.onAnswerPayment({currentTarget:{dataset:{token,choice:'confirm'}}})
  await click
  assert.equal(calls.filter(x=>x==='order.createOrder').length,1)
  assert.equal(paid.length,1)
  assert.equal(home.data.active,true)
  const history=load('pages/orders/index')
  await history.onShow()
  assert.equal(history.data.rows.length,1)
  assert.equal(history.data.rows[0].orderId,paid[0].orderId)
  assert.equal(history.onShareAppMessage().path,'/pages/index/index')
  history.onUnload()
  await app.payment(provider.refund(paid[0],paid[0].amount),callback)
  await home.onShow()
  assert.equal(home.data.active,false)
  assert.equal(sessions.length,1)
})

test('leaving the page invalidates the payment confirmation and identity copy',async t=>{
  const {load,calls,copies,prompts}=connected(t)
  const home=load('pages/index/index')
  await home.onShow()
  await home.identity()
  const purchase=home.purchase()
  const token=home.data.paymentDialog.token
  home.onHide()
  prompts[0].success({confirm:true})
  home.onAnswerPayment({currentTarget:{dataset:{token,choice:'confirm'}}})
  await purchase
  assert.deepEqual(copies,[])
  assert.ok(!calls.includes('order.createOrder'))
})

test('real owner endpoints, scoped menus and roles revalidated upon returning to the console',async t=>{
  const {load,operator,client,as,calls}=connected(t)
  as(operator)
  const home=load('pages/index/index')
  await home.onShow()
  assert.equal(home.data.canManage,true)
  const consolePage=load('admin/index')
  await consolePage.onShow()
  assert.equal(calls.filter(x=>x==='admin.profile').length,1)
  assert.equal(consolePage.data.locked,false,consolePage.data.gateError)
  assert.ok(!consolePage.data.error,consolePage.data.error)
  assert.equal(consolePage.data.lifetime.net,'¥0.00')
  assert.deepEqual(consolePage.data.extras,[])
  for(const section of ['orders','products','members','rights','refunds']){
    const page=load('admin/commerce/index',{section})
    await page.onShow()
    assert.equal(page.data.shield,false,page.data.error)
    assert.equal(page.data.section,section)
    assert.ok(!page.data.error,page.data.error)
    if(section==='products')assert.equal(page.data.items[0].title,'月卡')
    page.onHide()
    page.onUnload()
  }
  consolePage.onHide()
  as(client)
  await consolePage.onShow()
  assert.equal(consolePage.data.locked,true)
  assert.deepEqual(consolePage.data.links,[])
})

test('extension visibility requires a verified role and a matching local page',async t=>{
  const extension={id:'reports',version:1,menu:{title:'报表',action:'ext.reports.read'},
    actions:{'ext.reports.read':{roles:['owner'],write:false,run:()=>({})}}}
  const {dir,load,as,operator,navigation}=connected(t,{extensions:[extension]})
  as(operator)
  const admin=load('admin/index')
  await admin.onShow()
  assert.deepEqual(admin.data.extras,[])
  const local=require(path.join(dir,'admin/application'))
  local.extensionPage=id=>id==='reports'?'/admin/extensions/reports/index':''
  admin.onHide()
  await admin.onShow()
  assert.deepEqual(admin.data.extras.map(x=>x.id),['reports'])
  const click=id=>admin.openExtension({currentTarget:{dataset:{id}}})
  click('other')
  click('reports')
  local.extensionPage=()=>'/admin/commerce/index?section=orders'
  click('reports')
  admin.onHide()
  click('reports')
  assert.deepEqual(navigation,['/admin/extensions/reports/index'])
})

test('the portal does not expose a channel-disabled product',async t=>{
  const {load,db}=connected(t)
  db.data.get('live_commerce_products').get('month').wxEnabled=false
  const home=load('pages/index/index')
  await home.onShow()
  assert.equal(home.data.error,'')
  assert.deepEqual(home.data.cards,[])
})

test('offline workbench shows no effective version, tracks shortcut drafts and cancels without writes',async t=>{
  const saved=new Map(), toasts=[]
  const {dir,load,requests}=preview(t,{wx:{
    getStorageSync:key=>saved.get(key)??'',
    setStorageSync:(key,value)=>saved.set(key,value),
    showToast:({title})=>toasts.push(title)
  }})
  // Include application-owned shortcuts so this also covers the six-item limit.
  const ext=require(path.join(dir,'admin/application'))
  ext.shortcutsAfter={orders:[['one','报表一','orders.list'],['two','报表二','orders.list'],['three','报表三','orders.list']]}
  const page=load('admin/index')
  await page.onShow()
  const markup=fs.readFileSync(path.join(dir,'admin/index.wxml'),'utf8')
  assert.ok(!page.data.edition?.effective)
  assert.match(markup,/搭木 DamuKit.*edition.effective/)
  assert.doesNotMatch(markup,/kitVersion/)
  assert.match(markup,/已选 \{\{selectedCount\}\}\/\{\{shortcutLimit\}\}/)
  assert.match(markup,/bindtap="cancelLinks">取消/)
  assert.match(markup,/当前环境/)
  const ids=()=>page.data.links.map(x=>x.id)
  const original=ids()
  const pick=id=>page.checkLink({currentTarget:{dataset:{id}}})
  const available=page.data.options.filter(x=>!x.on)
  assert.ok(available.length>=3)
  page.customize()
  assert.equal(page.data.selectedCount,4)
  pick(available[0].id)
  pick(available[1].id)
  pick(available[2].id)
  assert.equal(page.data.selectedCount,6)
  assert.equal(page.data.options.filter(o=>o.on).length,6)
  assert.equal(toasts.at(-1),'最多保留 6 个入口')
  page.selectPeriod({currentTarget:{dataset:{i:1}}})
  assert.equal(page.data.readyData,true)
  page.cancelLinks()
  assert.equal(page.data.editing,false)
  assert.deepEqual(ids(),original)
  assert.deepEqual(page.data.options.filter(x=>x.on).map(x=>x.id),original)
  assert.equal(saved.size,0)
  page.customize()
  pick(original[0])
  assert.equal(page.data.selectedCount,3)
  page.saveLinks()
  assert.deepEqual(ids(),original.slice(1))
  assert.equal(saved.size,1)
  page.customize()
  pick(original[0])
  assert.equal(page.leaveStep(),true)
  assert.equal(page.data.selectedCount,3)
  assert.deepEqual(ids(),original.slice(1))
  page.onHide()
  await page.onShow()
  assert.deepEqual(ids(),original.slice(1))
  assert.equal(requests(),0)
  page.onUnload()
})

const activeEdition=(server='1.0.0')=>({state:'active',client:'1.0.0',server,effective:server,needsCloud:false,needsClient:false})

test('workbench reuses its authorized summary for the effective edition and clears it on failure and identity changes',async t=>{
  const calls=[]
  const profile={actorId:'owner-one',role:'owner',dev:false,permissions:['studio.overview']}
  let result={edition:activeEdition('1.0.1')}
  const {load}=preview(t,{live:true,wx:{
    cloud:{init(){},async callFunction({data:{action,payload}}){
      calls.push({action,payload})
      if(!result)throw Error('offline')
      return {result:{ok:true,profile:{...profile},data:action==='studio.overview'?result:{}}}
    }}
  }})
  const home=load('admin/index')
  await home.onShow()
  assert.deepEqual(calls.map(c=>c.action),['profile','studio.overview'])
  assert.equal(calls[1].payload.kitVersion,'1.0.0')
  assert.equal(home.data.edition.effective,'1.0.1')
  result=null
  await home.retry()
  assert.ok(home.data.error)
  assert.ok(!home.data.edition?.effective)
  result={edition:activeEdition()}
  await home.retry()
  assert.equal(home.data.edition.effective,'1.0.0')
  home.onHide()
  profile.actorId='owner-two'
  result={}
  await home.onShow()
  assert.equal(home.data.edition.state,'unknown')
  assert.ok(!home.data.edition.effective)
})

function versionScreen(t,version,kitVersion) {
  const calls=[]
  const profile={actorId:'local-owner',role:'owner',dev:false,permissions:['studio.version','studio.update','studio.check']}
  const {load}=preview(t,{live:true,kitVersion,wx:{
    stopPullDownRefresh(){},
    cloud:{init(){},async callFunction({data:{action,payload}}){
      calls.push({action,payload})
      const data=action==='studio.version'?await version(payload):{}
      return {result:{ok:true,profile,data}}
    }}
  }})
  return {page:load('admin/studio/version'),calls,profile}
}

test('only an explicit version button reads the release catalog and never requests a deployment',async t=>{
  const now=Date.now()
  let result={state:'current',target:'1.0.0',checkedAt:now}
  const {page,calls,profile}=versionScreen(t,payload=>({
    update:{level:'unknown',reasons:['请先同步商业系统版本记录']},
    edition:activeEdition(payload.checkRelease?result.server:undefined),
    catalog:{current:payload.kitVersion,server:'1.0.0',...(payload.checkRelease?result:{state:'idle'})}
  }))
  profile.permissions=['studio.version']
  await page.onShow()
  await page.onPullDownRefresh()
  assert.equal(page.data.catalog.current,'1.0.0')
  assert.equal(page.data.catalog.state,'idle')
  assert.equal(page.data.showPlan,false)
  assert.ok(calls.every(c=>!Object.hasOwn(c.payload,'checkRelease')))
  await Promise.all([page.checkUpdate(),page.checkUpdate()])
  assert.equal(calls.filter(c=>c.payload.checkRelease).length,1)
  assert.deepEqual(calls.at(-1),{action:'studio.version',payload:{kitVersion:'1.0.0',envVersion:'develop',checkRelease:true}})
  assert.equal(page.data.catalog.title,'已是最新版本')
  assert.ok(page.data.catalog.checked)
  result={state:'available',target:'1.1.0',checkedAt:now,cloud:true,client:false,review:false}
  await page.checkUpdate()
  assert.equal(page.data.catalog.target,'1.1.0')
  assert.deepEqual(page.data.catalog.impact.map(row=>row.value),['需要','无需','无需'])
  await page.requestUpdate({currentTarget:{dataset:{mode:'full'}}})
  assert.ok(calls.every(c=>['studio.version','profile'].includes(c.action)))
  result={state:'current',target:'1.1.0',server:'1.1.0',checkedAt:now}
  await page.checkUpdate()
  assert.equal(page.data.catalog.title,'已是最新版本')
  assert.equal(page.data.edition.effective,'1.1.0')
  assert.equal(page.data.edition.client,'1.0.0')
  result={state:'available',target:'1.0.0',server:'0.9.0',cloud:true,client:false,review:false,checkedAt:now}
  await page.checkUpdate()
  assert.equal(page.data.catalog.title,'云端待更新')
  result={state:'current',current:'1.2.0',target:'1.2.0',checkedAt:now}
  await page.checkUpdate()
  assert.equal(page.data.catalog.state,'unverified')
  result={state:'error',reason:'请检查商业库只读权限'}
  await page.checkUpdate()
  assert.equal(page.data.catalog.reason,result.reason)
  assert.equal(page.data.catalog.target,'')
  const count=calls.length
  page.onHide()
  await page.checkUpdate()
  assert.equal(calls.length,count)
})

test('version details distinguish installed client, effective cloud patch and latest release without guessing',async t=>{
  const now=Date.now()
  let result={edition:activeEdition('1.0.1'),catalog:{state:'idle',current:'1.0.0',server:'1.0.1'}}
  const {page}=versionScreen(t,()=>result)
  await page.onShow()
  assert.equal(page.data.edition.effective,'1.0.1')
  assert.equal(page.data.edition.client,'1.0.0')
  assert.equal(page.data.catalog.target,'')
  assert.equal(page.data.detailsOpen,false)
  page.toggleDetails()
  assert.equal(page.data.detailsOpen,true)
  page.toggleGuide()
  page.selectGuide({currentTarget:{dataset:{id:'upgrade'}}})
  assert.match(page.data.aiText,/SKILL.md.*docs\/upgrade.md.*升级到最新兼容正式版/)
  assert.ok(fs.readFileSync(path.join(__dirname,'../README.md'),'utf8').includes(page.data.aiText))
  const markup=fs.readFileSync(path.join(__dirname,'../ui/shared/admin/studio/version.wxml'),'utf8')
  assert.match(markup,/edition.effective/)
  assert.match(markup,/bindtap="toggleDetails"/)
  assert.match(markup,/edition.client/)
  assert.match(markup,/edition.server/)
  assert.doesNotMatch(markup,/正式发布前需通过微信审核|内置商业系统/)
  result={edition:{...activeEdition('1.0.2'),state:'pending',effective:'',needsClient:true},
    catalog:{state:'available',target:'1.0.2',current:'1.0.0',server:'1.0.2',checkedAt:now,cloud:false,client:true,review:true}}
  await page.checkUpdate()
  assert.equal(page.data.edition.state,'pending')
  assert.deepEqual(page.data.catalog.impact.map(x=>x.value),['无需','需要','需要'])
  result.catalog.state='current'
  await page.checkUpdate()
  assert.equal(page.data.catalog.state,'unverified')
  result={catalog:{state:'current',current:'1.0.0',server:'1.0.0',target:'1.0.0',checkedAt:now}}
  await page.checkUpdate()
  assert.equal(page.data.catalog.state,'unverified')
  assert.equal(page.data.edition.state,'unknown')
  page.onHide()
  page.toggleDetails()
  await page.onShow()
  assert.equal(page.data.detailsOpen,false)
})

test('2.0.2 client with 2.0.4 service keeps the 2.0.3 cloud patch and reports the pending client separately',async t=>{
  const {runtimeEdition}=require('../modules/admin/edition')
  const pin={version:'2.0.4',sha256:'a'.repeat(64)}
  const {page}=versionScreen(t,({kitVersion,checkRelease})=>({
    edition:runtimeEdition(pin,kitVersion),
    catalog:checkRelease?{state:'available',server:pin.version,current:kitVersion,target:'2.0.4',
      cloud:false,client:true,review:true,checkedAt:Date.now()}:null
  }),'2.0.2')
  await page.onShow()
  assert.equal(page.data.build,'1.0.0')
  assert.equal(page.data.edition.effective,'2.0.3')
  assert.equal(page.data.edition.needsClient,true)
  assert.equal(page.data.catalog.target,'')
  await page.checkUpdate()
  assert.equal(page.data.catalog.target,'2.0.4')
  assert.equal(page.data.edition.effective,'2.0.3')
  assert.equal(page.data.edition.client,'2.0.2')
  assert.equal(page.data.edition.server,'2.0.4')
  assert.deepEqual(page.data.catalog.impact.map(x=>x.value),['无需','需要','需要'])
})

test('old management services cannot confirm the latest release, and late results stay hidden',async t=>{
  let reply=()=>({update:{level:'unknown',reasons:['请先同步商业系统版本记录']}})
  const {page,calls,profile}=versionScreen(t,()=>reply())
  await page.onShow()
  assert.equal(page.data.catalog.current,'1.0.0')
  await page.checkUpdate()
  assert.match(page.data.catalog.reason,/请先更新管理云函数/)
  assert.equal(page.data.showPlan,false)
  let finish
  reply=()=>new Promise(resolve=>{finish=resolve})
  const checking=page.checkUpdate()
  page.onHide()
  finish({catalog:{state:'current',current:'1.0.0',target:'1.0.0',checkedAt:Date.now()}})
  await checking
  assert.equal(page.data.catalog,null)
  profile.permissions=[]
  await page.onShow()
  assert.equal(page.data.locked,true)
  const count=calls.length
  await page.checkUpdate()
  assert.equal(calls.length,count)
})

test('manual release plans and existing CI checks keep their separate actions',async t=>{
  const plan={level:'review',current:'1.0.0',target:'1.1.0',checkedAt:Date.now(),planId:'a'.repeat(64),canRequest:true}
  const {page,calls}=versionScreen(t,()=>({update:plan,catalog:{state:'idle',current:'1.0.0'}}))
  await page.onShow()
  await page.checkUpdate()
  assert.equal(page.data.showPlan,true)
  assert.equal(page.data.update.full,true)
  assert.equal(page.planId,plan.planId)
  plan.task={state:'queued',mode:'full',at:Date.now()}
  plan.canCancel=true
  await page.retry()
  assert.equal(page.data.update.cancel,true)
  await page.checkUpdate()
  assert.equal(calls.at(-1).payload.checkRelease,undefined)
  delete plan.task
  plan.remote=true
  await page.retry()
  assert.equal(page.data.catalog,null)
  assert.equal(page.data.showPlan,true)
  await page.checkUpdate()
  assert.deepEqual(calls.slice(-3).map(c=>c.action),['profile','studio.check','studio.version'])
  assert.equal(calls.at(-1).payload.checkRelease,undefined)
})

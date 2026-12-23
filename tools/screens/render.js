'use strict'
const fs=require('fs'),vm=require('vm'),path=require('path'),{spawnSync}=require('child_process')
const width=Number(process.env.WX_WIDTH||390)
const dir=process.argv[2]
if(!/^\/tmp\/commerce-compile-[A-Za-z0-9]+\/project$/.test(dir)||JSON.parse(fs.readFileSync(dir+'/project.config.json')).appid!=='touristappid')throw Error('offline only')
const root=dir+'/miniprogram'
if(require(root+'/utils/commerce-target').mode!=='offline')throw Error('Not offline')
const compiler=['app.asar.unpacked','package.nw']
  .map(bundle=>path.join('/Applications/wechatwebdevtools.app/Contents/Resources',bundle,'node_modules/wcc-exec/wcc'))
  .find(file=>fs.existsSync(file))
if(!compiler)throw Error('Cannot find wcc in the installed WeChat DevTools for macOS')
const templates=fs.readdirSync(root,{recursive:true}).filter(f=>/\.wx(ml|s)$/.test(f)).map(f=>'./'+f).sort()
const compiled=spawnSync(compiler,templates,{cwd:root,maxBuffer:1e7,timeout:4000})
if(compiled.error || compiled.status!==0)throw compiled.error || Error('WXML failed')
if(process.env.WX_DEMO_TIME)Date.now=()=>Number(process.env.WX_DEMO_TIME)
const ctx={window:{},console}
vm.runInNewContext(compiled.stdout.toString('utf8'),ctx)
let registered,component
global.Page=p=>registered=p
global.Component=p=>component=p
global.getCurrentPages=()=>[{},{}]
global.wx={getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),getDeviceInfo:()=>({platform:'devtools'}),
  getWindowInfo:()=>({windowWidth:width,statusBarHeight:0}),getEnterOptionsSync:()=>({scene:1001}),
  getStorageSync:()=>'',hideShareMenu(){},showToast(){},pageScrollTo(){},removeStorageSync(){},setStorageSync(){}}
const styles=new Set()
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const px=s=>s.replace(/(-?\d*\.?\d+)rpx/g,(_,n)=>String(Math.round(Number(n)*width/750*100)/100)+'px')
function css(file){
  const content=fs.readFileSync(file,'utf8').replace(/@import\s+["']([^"']+)["'];/g,(_,name)=>css(path.resolve(path.dirname(file),name)))
  return px(content.replace(/:host\b/g,'page'))
}
const setData=function(values,done){Object.assign(this.data,values);if(done)done()}
const components=new Map()
function tree(route,data){
  const render=ctx.$gwx('./'+route+'.wxml')
  styles.add(css(root+'/'+route+'.wxss'))
  return render(data)
}
function draw(obj,scope){
  if(obj==null)return ''
  if(typeof obj!=='object')return esc(obj)
  if(!obj.tag||obj.tag==='virtual')return (obj.children||[]).map(child=>draw(child,scope)).join('')
  const name=obj.tag.replace(/^wx-/,'')
  const attrs=obj.attr||{}
  if(scope[name]){
    const dest=scope[name].replace(/^\//,'')
    if(!components.has(dest)){
      require(root+'/'+dest)
      components.set(dest,component)
    }
    const c=components.get(dest)
    const inst={...c.methods,data:{...c.data,...attrs},setData,triggerEvent(){}}
    c.lifetimes?.attached?.call(inst);c.lifetimes?.ready?.call(inst)
    const parsed=tree(dest,inst.data)
    return parsed.children.map(child=>draw(child,{})).join('')
  }
  const properties=Object.entries(attrs).filter(([k,v])=>v!==false&&v!=null&&/^(?:style|class|size|disabled|placeholder|value|hidden|type)$/.test(k)).map(([k,v])=>k+'="'+esc(k==='style'?px(v):v)+'"').join(' ')
  return '<'+name+' '+properties+'>'+(obj.children||[]).map(child=>draw(child,scope)).join('')+(name==='input'?'':'</'+name+'>')
}
const output=path.join(process.env.WX_DEMO_OUT||__dirname,width===390?'rendered':'rendered-'+width)
fs.mkdirSync(output,{recursive:true})
const simulate=process.env.RENDER_TRADES==='1'
if(simulate){
  // Same isolated read-only role fixture as tests/ui-refund.test.js. No cloud or write adapter is provided.
  const local=require(root+'/utils/cloud-target')
  const fixture=require(root+'/utils/offline')
  const {data:{items:[item]}}=fixture.read('admin',{action:'orders.list'})
  const actor={actorId:'test-only',role:'owner',dev:false,permissions:['orders.list','orders.detail','orders.check','orders.submitRefund','members.detail']}
  const order={...item,version:1,activeDays:30,events:[{at:item.createdAt,label:'提交订单'},{at:item.createdAt+30000,label:'已付款并开通'}],user:'示例用户 01',submitted:true,
    access:{active:true,expiresAt:item.createdAt+30*86400000},
    trades:[{tradeId:item.id+'-01',maxRefund:item.price,canSubmitRefund:true,channelName:'普通支付',attemptAt:item.createdAt,grant:'已发放',
      payment:{channel:'wx',amount:item.price,refundAmount:0,platformId:'DEMO-PLATFORM-0001',transactionId:'DEMO202612210000001',paidAt:item.createdAt+30000,granted:true,parts:[]}}]}
  local.target=()=>({dev:false,invoke:async(service,{action})=>{
    if(service!=='admin'||!['profile','orders.detail'].includes(action))throw Error('read only')
    return {ok:true,profile:actor,data:action==='orders.detail'?order:{}}
  }})
}
const screens=simulate?{detail:'admin/commerce/index?section=orders&orderId=sample',refund:'admin/commerce/index?section=orders&orderId=sample'}:{history:'pages/orders/index',member:'pages/index/index',dashboard:'admin/index',resources:'admin/studio/resources',
  orders:'admin/commerce/index?section=orders',products:'admin/commerce/index?section=products',
  users:'admin/commerce/index?section=members',finance:'admin/commerce/index?section=refunds',
  settings:'admin/studio/more',search:'admin/studio/search',versions:'admin/studio/version',
  personnel:'admin/studio/team',audit:'admin/studio/audit'}
async function main(){
  for(const [k,p] of Object.entries(screens)){
    const [route,query]=p.split('?'),target=root+'/'+route
    delete require.cache[require.resolve(target)];require(target)
    const page={...registered,data:JSON.parse(JSON.stringify(registered.data)),setData}
    await page.onLoad?.(Object.fromEntries(new URLSearchParams(query)))
    await page.onShow?.()
    if(k==='refund')page.action({currentTarget:{dataset:{mode:'submitRefund',idx:0}}})
    await new Promise(resolve=>setTimeout(resolve,50))
    if(page.data.error||page.data.shield||page.data.locked||page.data.loading){console.log(k,'skip',page.data.error||page.data.gateError);continue}
    // A documentation-only projection for the offline templates. This code
    // never goes into either app package or any connected environment.
    if(k==='dashboard'||k==='versions'){
      const {kitVersion}=require(root+'/utils/commerce-sdk/build-info')
      const edition=require('../../modules/admin/edition').measure(kitVersion,kitVersion)
      page.setData({edition})
      if(k==='versions'){
        page.setData({catalog:{state:'idle',title:'尚未检查',target:'',reason:'',impact:[]}})
        page.toggleDetails()
      }
    }
    styles.clear()
    styles.add(css(root+'/app.wxss'))
    const markup=draw(tree(route,page.data),JSON.parse(fs.readFileSync(target+'.json')).usingComponents||{})
    const head='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src none; style-src \'unsafe-inline\'"><meta name="viewport" content="width=device-width,initial-scale=1">'
    const reset='html,body{margin:0;padding:0} page,view,picker,scroll-view{display:block}page{min-height:100vh}button{position:relative;box-sizing:border-box;display:block;margin-left:auto;margin-right:auto;padding:0 14px;border:none;text-align:center;line-height:2.55555556;font-size:18px;color:black;font-family:inherit;border-radius:5px;background-color:#f8f8f8;overflow:hidden}button[size=mini]{display:inline-block;line-height:2.3;font-size:13px;padding:0 1.34em}input{font:inherit;border:none;padding:0}text{display:inline}[hidden]{display:none!important}'
    fs.writeFileSync(output+'/'+k+'.html',head+'<style>'+reset+'\n'+Array.from(styles).join('\n')+'</style><body>'+markup+'</body></html>')
    console.log(k,markup.replace(/<[^>]+>/g,'').slice(0,96))
    page.onHide?.();page.onUnload?.()
  }
}
main().catch(e=>{console.error(e.message,e.stack?.slice(0,400));process.exitCode=1})

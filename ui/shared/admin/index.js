'use strict'
const app=require('./application')
const {kitVersion}=require('../utils/commerce-sdk/build-info')
const {resolveEdition}=require('./edition')
const {offline}=require('../utils/cloud-target').target()
const shortcutLimit=6
const {viewResources}=require('./studio/resource-view')
const {revision}=require('./commerce/changes')
const lifetime=require('./commerce/lifetime')
const {screen,api,go,DAY,date,stamp,midnight,amount,toast,getPref,putPref} = require('./studio/page')
const periods = ['今日','昨日','近 7 天','近 30 天','自定义']
const shortcuts=[
  ['orders','订单中心','orders.list','trade'],
  ['members','用户档案','members.detail'],
  ['refunds','对账','finance.report'],
  ['products','商品管理','products.list'],
  ['audit','操作审计','audit.list'],
  ['rights','权益调整','members.adjust']
].flatMap(row=>[row,...(app.shortcutsAfter?.[row[0]]||[])])
const modes={active:'有效会员',permanent:'永久会员',newMembers:'期间新增',expiring:'7 天内到期'}

// The backend can grant a menu permission, but only local code registers its route.
function extensionRoute(item) {
  if(!item || !/^[a-z][a-z0-9-]{1,35}$/.test(item.id) || typeof item.action!=='string' ||
     !item.action.startsWith('ext.'+item.id+'.') || !api.can(item.action))return ''
  const route=app.extensionPage?.(item.id)
  return route==='/admin/extensions/'+item.id+'/index'?route:''
}
function period(i,p) {
  if(i===0)return {}
  if(i===4)return {from:midnight(p.fromDay),to:midnight(p.toDay)+DAY}
  const tomorrow=midnight(date(Date.now()))+DAY
  const to=tomorrow-(i===1?DAY:0)
  return {from:to-[0,1,7,30][i]*DAY,to}
}
const display=value=> Number.isSafeInteger(value)?String(value):'待核实'
function view(data) {
  const m=data.money
  const cutoff=stamp(data.asOf)
  const first=date(data.from), last=date(data.to-1)
  const markers={trade:api.can('orders.list')&&(data.pending||[]).some(x=>x.count>0),...app.markers(data,api.can)}
  const panel=app.overviewPanel?.(data,api.can,{display,stamp})||null
  return {cutoff,dates:first===last?first:first+' 至 '+last,from:data.from,to:data.to,
    fromDay:first,toDay:last,partial:data.partial,unknownCount:data.unknownCount||0,failed:(data.failed||[]).join('、'),readyData:true,
    figures:m ? [['收款','payments',m.gross,'income'],['退款','refunds',m.refunds,'returned'],['期间净收','payments',m.net,'profit'],['付费人数','payments',m.payers,'payers']]
      .map(([label,id,n,tone],i)=>({label,id,tone,value:i===3?display(n):amount(n),
        sign:n>0 && i<2 ? (i===0?'+':'-') : '',money:i!==3,large:String(n).length>8,all:i===2})):null,
    members:data.members?Object.keys(modes).filter(k=>Object.prototype.hasOwnProperty.call(data.members,k)).map(k=>({label:modes[k],value:display(data.members[k]),filter:k==='newMembers'?'new':k})):null,
    markers,panel}
}
Page(screen({
  title:'管理工作台',permission:'studio.overview',revalidate:true,
  data:{edition:null,shortcutLimit,selectedCount:0,periods,period:0,panel:null,extras:[],resources:null,lifetime:null,markers:{},canMonitor:false,readyData:false,options:[],links:[],hidden:false,today:date(Date.now()),fromDay:'',toDay:'',custom:false},
  beforeReveal() {
    return {editing:false,edition:null,readyData:false,resources:null,markers:{},panel:null,lifetime:null,figures:null,members:null,extras:[]}
  },
  ready(first,profile) {
    if(profile)this.registered=(profile.menus||[]).filter(extensionRoute)
      .map(({id,title,action})=>({id,title,action}))
    const extras=this.registered||[]
    const choices=shortcuts.filter(x=>api.can(x[2]))
    const pref=getPref('shortcuts_'+this.data.role,choices.slice(0,4).map(x=>x[0]))
    const selected=Array.isArray(pref)?pref.map(id=>id==='payments'?'refunds':app.shortcutAliases?.[id]||id):[]
    const options=choices.map(([id,label,,marker=''])=>({id,label,marker,on:selected.includes(id)}))
    const links=options.filter(x=>x.on)
    this.setData({options,extras,links,selectedCount:links.length,canSearch:api.can('studio.search'),hidden:getPref('amounts',false)===true,
      canSeeMoney:api.can('finance.report'),canSeeMembers:api.can('members.list'),
      today:date(Date.now()),canMonitor:api.can('ops.health'),
      ...(first?{fromDay:date(Date.now()),toDay:date(Date.now())}:{})})
  },
  resetPrivate() {
    this.registered=[]
    this.retryUsageAt=0
    this.usageJob=null
    this.totals=null
  },
  loadUsage(commit,forced) {
    if(!api.can('ops.health'))return
    const now=Date.now()
    if(!forced) {
      const saved=api.recentUsage()
      if(saved)return commit({resources:viewResources(saved.resources,saved.asOf)})
      if(now<this.retryUsageAt)return commit({resources:viewResources(null,now)})
    }
    // Cloud usage can load independently of the business summary.
    if(!this.usageJob) {
      const job=api.call('ops.health').finally(()=>{if(job===this.usageJob)this.usageJob=null})
      this.usageJob=job
    }
    const identity=this.identity
    this.usageJob.then(r=>{
      if(this.identity!==identity || !api.can('ops.health'))return
      const value=r.resources||null
      const at=Number(r.asOf)||now
      this.retryUsageAt=value?0:Date.now()+60000
      commit({resources:viewResources(value,at,r.unconfigured)})
    }).catch(e=>{
      if(this.identity!==identity)return
      if(['DENIED','FORBIDDEN','DISABLED','STALE_SESSION'].includes(e.code)) {
        if(this.shown)this.discardPrivate('请重新核对管理权限')
        return
      }
      this.retryUsageAt=Date.now()+60000
      commit({resources:viewResources(null,now)})
    })
  },
  load(commit,forced,current) {
    this.loadUsage(commit,forced)
    const summaryRevision=revision()
    const changed=summaryRevision!==(this.data.summaryRevision||0)
    commit({edition:null,...(changed?{readyData:false}:{})})
    const params={...period(this.data.period,this.data),refresh:forced}
    if(changed)Object.assign(params,{refresh:true,afterReview:true})
    lifetime.load(this,this.identity,params,commit,()=>{
      if(current())this.discardPrivate('请重新核对管理权限')
    })
    return api.call('studio.overview',{...params,kitVersion}).then(r=>commit({
      ...view(r),summaryRevision,edition:resolveEdition(offline?null:r.edition,kitVersion)
    }))
  },
  selectPeriod(e) {
    if(this.data.loading || this.data.editing)return
    const i=Number(e.currentTarget.dataset.i)
    if(i===4)return this.setData({custom:!this.data.custom,start:this.data.fromDay,end:this.data.toDay})
    if(i===this.data.period)return this.setData({custom:false})
    this.setData({period:i,custom:false,readyData:false})
    this.refresh(false)
  },
  pickDate(e) { this.setData({[e.currentTarget.dataset.field]:e.detail.value}) },
  applyPeriod() {
    if(this.data.loading || this.data.editing)return
    const {start,end}=this.data
    if(start>end || midnight(end)-midnight(start)>=93*DAY)return toast('请选择不超过 93 天的日期区间')
    this.setData({period:4,fromDay:start,toDay:end,custom:false,readyData:false})
    this.refresh(false)
  },
  toggleMoney() {
    if(putPref('amounts',!this.data.hidden))this.setData({hidden:!this.data.hidden})
  },
  customize() {
    if(!this.data.locked && !this.data.loading)this.setData({editing:true,custom:false})
  },
  checkLink(e) {
    if(this.data.locked || !this.data.editing)return
    const options=this.data.options.map(x=>x.id===e.currentTarget.dataset.id?{...x,on:!x.on}:x)
    const selectedCount=options.filter(x=>x.on).length
    if(selectedCount>shortcutLimit)return toast('最多保留 '+shortcutLimit+' 个入口')
    this.setData({options,selectedCount})
  },
  saveLinks() {
    if(this.data.locked || !this.data.editing)return
    const links=this.data.options.filter(x=>x.on)
    if(putPref('shortcuts_'+this.data.role,links.map(x=>x.id)))this.setData({links,editing:false})
  },
  cancelLinks() {
    if(!this.data.editing)return false
    const selected=new Set(this.data.links.map(x=>x.id))
    const options=this.data.options.map(x=>({...x,on:selected.has(x.id)}))
    this.setData({editing:false,options,selectedCount:selected.size})
    return true
  },
  leaveStep() { return this.cancelLinks() },
  openExtension(e) {
    if(this.data.locked||this.data.editing)return
    const route=extensionRoute(this.registered?.find(item=>item.id===e.currentTarget.dataset.id))
    if(route)wx.navigateTo({url:route})
  },
  jump(e) {
    if(this.data.locked || this.data.editing)return
    const {id,filter,period:useDates,all}=e.currentTarget.dataset
    const range=(useDates||id==='orders'||id==='search')&&this.data.from&&this.data.to?{from:this.data.from,to:this.data.to}:{}
    if(id==='health'&&api.can('ops.health'))return go('/admin/studio/resources')
    if(id==='search'&&api.can('studio.search'))return go('/admin/studio/search',range)
    if(id==='untimed'&&this.data.canSeeMoney)return go('/admin/commerce/index?section=refunds',{...range,type:'unknown'})
    if(id==='audit'&&api.can('audit.list'))return go('/admin/studio/audit')
    if(['orders','members','payments','refunds','products','rights'].includes(id)) {
      const type=all?'all':useDates&&id==='refunds'?'refund':''
      return go('/admin/commerce/index?section='+id,{...range,filter:filter||'',...(type?{type}:{})})
    }
    const shortcut=shortcuts.find(item=>item[0]===id)
    const route=shortcut&&api.can(shortcut[2])&&app.page(id)
    if(route)return go(route,app.shortcutParams?.(id,filter,this.data.panel))
  }
}))

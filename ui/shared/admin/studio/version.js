const {screen,api,go,stamp,confirm,toast,revoked}=require('./page')
const {presentUpdate,presentCatalog,confirmation}=require('./version-update')
const {resolveEdition}=require('../edition')
const {offline}=require('../../utils/cloud-target').target()
const guide=require('./ai-guide')
const {serviceVersions}=require('../service-versions')
const {build,kitVersion}=require('../../utils/commerce-sdk/build-info')
const {versionLabels:labels,moduleLabels:customModules,configPage}=require('../application')
const clearUpdate=()=>({edition:null,update:null,catalog:null,showPlan:false,planOpen:false})
const modules={
  'runtime.identity':'身份验证','activity.events':'服务记录','account.benefits':'会员权益',
  'member.summary':'会员概览',
  'order.catalog':'商品目录','order.checkout':'下单与关单','order.attempts':'支付流水',
  'order.history':'订单记录','order.review':'单笔核对','payment.wechat':'微信支付',
  'payment.sync':'交易同步','payment.ledger':'交易账本','payment.legacy':'历史订单',
  'payment.notification':'微信通知','payment.verify':'交易核验','payment.delivery':'发货',
  'payment.refund':'退款','payment.reconcile':'自动对账','admin.permissions':'管理权限',
  'admin.deployment-evidence':'版本核验','admin.commerce':'交易管理','admin.ops':'运营管理',
  'admin.studio':'工作台',...customModules
}
Page(screen({
  title:'版本记录',permission:'studio.version',revalidate:true,
  data:{items:[],services:[],hasConfig:false,expanded:'',details:[],build,observed:'',detailsOpen:false,
    ...clearUpdate(),aiChoices:guide.choices,aiOpen:false,aiScene:'',aiText:''},
  resetPrivate() {this.planId=''},
  beforeReveal() {this.resetPrivate();return {...clearUpdate(),detailsOpen:false,aiOpen:false,aiScene:'',aiText:''}},
  async load(commit,forced,current,checkRelease=false) {
    this.resetPrivate()
    commit(clearUpdate())
    let observed='',envVersion=''
    try {
      const info=wx.getAccountInfoSync().miniProgram
      if(['develop','trial','release'].includes(info.envVersion))envVersion=info.envVersion
      if(envVersion==='release')observed=info.version||''
    } catch (_) {}
    const r=await api.call('studio.version',{kitVersion,envVersion,...(checkRelease?{checkRelease:true}:{})})
    if(current && !current())return
    const items=Object.keys(labels).map(id=>{
      const row=(r.functions||[]).find(x=>x.id===id && x.at>0 && x.version)
      return {id,label:labels[id],version:row?row.version:'',at:row?stamp(row.at):''}
    }).filter(x=>x.version || x.id==='client' || x.id==='rules')
    const services=serviceVersions(r.services).map(x=>({...x,at:x.at?stamp(x.at):''}))
    const update=presentUpdate(r.update,this.data.role==='owner' && api.can('studio.update'))
    const edition=resolveEdition(offline?null:r.edition,kitVersion)
    const catalog=update.remote?null:presentCatalog(r.catalog,kitVersion,checkRelease,offline,edition)
    const showPlan=!!(update.remote||update.full||update.task||['direct','review','blocked'].includes(update.level))
    if(update.full || update.cancel)this.planId=r.update.planId
    commit({hasConfig:!!configPage&&api.can('ops.config'),observed,edition,items,services,expanded:'',details:[],cutoff:stamp(r.asOf),update,catalog,showPlan,error:''})
    if(forced && showPlan && update.level!=='unknown')toast('已核对同步记录')
  },
  toggleDetails(){
    if(this.data.locked || this.data.busy || this.data.loading || !this.data.edition)return
    this.setData({detailsOpen:!this.data.detailsOpen})
  },
  togglePlan(){
    if(this.data.locked || this.data.busy || this.data.loading || !this.data.update?.hasPlan)return
    this.setData({planOpen:!this.data.planOpen})
  },
  canUseGuide(){
    const {role,locked,busy,loading}=this.data
    return this.shown&&!locked&&!busy&&!loading&&role==='owner'&&api.can('studio.version')
  },
  toggleGuide(){
    if(!this.canUseGuide())return
    const aiOpen=!this.data.aiOpen,aiScene=aiOpen?'resume':''
    this.setData({aiOpen,aiScene,aiText:guide.instruction(aiScene)})
  },
  selectGuide(event){
    if(!this.canUseGuide()||!this.data.aiOpen)return
    const aiScene=event.currentTarget.dataset.id,aiText=guide.instruction(aiScene)
    if(aiText)this.setData({aiScene,aiText})
  },
  copyGuide(){
    if(!this.canUseGuide()||!this.data.aiOpen)return
    const text=guide.instruction(this.data.aiScene)
    if(!text||text!==this.data.aiText)return
    return this.task(async(commit,current)=>{
      await api.copy(text)
      if(current())toast('指令已复制')
    })
  },
  checkUpdate(){
    const {update,role}=this.data
    if(role!=='owner'||!api.can('studio.version'))return
    if(update?.refreshOnly)return this.retry()
    if(!update?.remote)return this.task((commit,current)=>this.load(commit,false,current,true),'loading')
    if(!api.can('studio.check'))return
    return this.task(async(commit,current)=>{
      const actor=await api.profile()
      if(!current())return
      if(actor.role!=='owner'||!api.can('studio.check')||[actor.actorId,actor.role,actor.dev].join('|')!==this.identity)
        throw revoked('权限已变化，请重新进入后台')
      this.resetPrivate()
      commit(clearUpdate())
      try {await api.write('studio.check',{})}
      catch(e){
        if(!current())return
        if(!['BUSY','UNKNOWN_RESULT'].includes(e.code)){
          commit({error:'检查未完成，请刷新记录'})
          throw e
        }
      }
      if(current())await this.load(commit,false,current)
    })
  },
  requestUpdate(event){
    const {mode}=event.currentTarget.dataset
    const {update,role,dev}=this.data
    const planId=this.planId
    const allowed=mode==='full'?update?.full:mode==='cloud'?update?.cloudOnly:mode==='cancel'&&update?.cancel
    if(role!=='owner' || !planId || !allowed || !api.can('studio.update'))return
    return this.task(async(commit,current)=>{
      const actor=await api.profile()
      if(!current())return
      if(actor.role!=='owner'||!api.can('studio.update')||[actor.actorId,actor.role,actor.dev].join('|')!==this.identity)
        throw revoked('权限已变化，请重新进入后台')
      if(!await confirm(...confirmation(update,mode,dev)) || !current() || this.planId!==planId)return
      // The worker, not this action, reports deployment. A lost acknowledgement
      // must be checked against server state before another request is allowed.
      this.resetPrivate()
      commit(clearUpdate())
      try {
        await api.write('studio.update',{planId,mode})
      } catch(e) {
        if(!current())return
        if(!['STALE','BUSY','UNKNOWN_RESULT'].includes(e.code)) {
          commit({error:'操作未确认，请刷新记录'})
          throw e
        }
        toast(e.code==='STALE'?'计划已变化，正在刷新':'正在核对任务状态')
      }
      if(!current())return
      try {await this.load(commit,false,current)}
      catch(e){
        commit({error:'任务状态暂未核实，请刷新记录'})
        throw e
      }
    })
  },
  toggleModules(event) {
    if(this.data.locked || this.data.loading)return
    const row=this.data.services.find(s=>s.id===event.currentTarget.dataset.id)
    if(!row?.modules.length)return
    const expanded=this.data.expanded===row.id?'':row.id
    const details=expanded?row.modules.map(part=>({...part,
      label:Object.prototype.hasOwnProperty.call(modules,part.id)?modules[part.id]:part.id})):[]
    this.setData({expanded,details})
  },
  config() {if(configPage&&api.can('ops.config'))go(configPage)}
}))

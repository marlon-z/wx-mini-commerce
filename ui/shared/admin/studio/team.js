const {screen,api,date,stamp,midnight,DAY,confirm,toast,scroll,revoked}=require('./page')
const auditReason=require('../audit-reason')
const roles=[
  {id:'viewer',label:'只读',hint:'仅查看脱敏汇总'},
  {id:'support',label:'客服',hint:'按完整编号核对订单与会员信息'},
  {id:'operator',label:'运营',hint:'查看运营数据，编辑业务草稿'},
  {id:'finance',label:'财务',hint:'核对收退款、账单与授权导出'}
]
function describe(r) {
  if (!r) return '未授权'
  if (!r.enabled) return '已停用'
  return r.roleText+(r.role==='finance'?(r.exportAllowed?' · 可导出':' · 不可导出'):'')+' · '+(r.expiresAt?date(r.expiresAt-1)+' 止':'长期')
}
function present(item) { return {...item,auth:describe(item),at:stamp(item.updatedAt)} }
Page(screen({
  title:'人员与权限',permission:'staff.list',
  data:{items:[],principal:'',roles,roleIndex:0,cursor:null,expiry:'',today:'',openid:'',reason:'',
    nickname:'',target:null,preview:null,step:false,stop:false,exportAllowed:false},
  ready() {this.setData({today:date(Date.now()),canAssign:api.can('staff.assign')})},
  resetPrivate() {this.approved=null},
  async load(commit,forced,current,append=false) {
    const r=await api.call('staff.list',{cursor:append?this.data.cursor:null})
    const items=r.items.map(present)
    commit({principal:r.principal,items:append?this.data.items.concat(items):items,cursor:r.cursor})
  },
  next() {return this.task(commit=>this.load(commit,false,null,true),'loading')},
  open(e) {
    if(this.data.busy || this.data.loading || !api.can('staff.assign'))return
    const {i,stop}=e.currentTarget.dataset
    const target=this.data.items[i]||null
    const expiry=target?(target.expiresAt?date(target.expiresAt-1):''):date(Date.now()+30*DAY)
    const title=stop?'停用人员':!target?'添加人员':target.enabled?'调整权限':'重新授权'
    this.setData({target,title,
      nickname:target?.name||'',openid:'',reason:'',roleIndex:target?roles.findIndex(r=>r.id===target.role):0,
      exportAllowed:!!(target?.enabled && target?.exportAllowed && !stop && (!target.expiresAt||target.expiresAt>Date.now())),
      expiry,stop:!!stop,step:true,preview:null,editing:true,error:''},()=>scroll())
  },
  leaveStep() {
    if (!this.data.step)return false
    this.approved=null
    this.setData({step:false,editing:false,preview:null,target:null,title:'人员与权限',
      nickname:'',reason:'',openid:'',error:''})
    return true
  },
  set(e) {
    if(this.data.busy)return
    this.approved=null
    const field=e.currentTarget.dataset.field
    this.setData({[field]:e.detail.value,preview:null,...(field==='roleIndex'?{exportAllowed:false}:{})})
  },
  permanent(e) {
    if(this.data.busy)return
    this.approved=null
    this.setData({expiry:e.detail.value?'':date(Date.now()+30*DAY),preview:null})
  },
  verify() {
    const {target,expiry,stop,reason,nickname,roleIndex,openid}=this.data
    const p={enabled:!stop,role:roles[roleIndex].id,name:nickname.trim(),reason:auditReason(reason,this.data.title),
      exportAllowed:!stop && roles[roleIndex].id==='finance' && this.data.exportAllowed,
      expiresAt:expiry?midnight(expiry)+DAY:0,...(target?{id:target.id}:{openid:openid.trim()})}
    return this.task(async(commit,current)=>{
      const r=await api.call('staff.preview',p)
      if(!current())return
      this.approved={...p,token:r.token}
      commit({preview:{name:r.after.name,ref:r.after.ref,before:describe(r.before),after:describe(r.after),reason:p.reason}})
    })
  },
  apply() {
    if(!this.approved || !this.data.preview)return
    const {name,ref,before,after,reason}=this.data.preview
    return this.task(async(commit,current)=>{
      const approved=this.approved
      const verified=await api.profile()
      if (!current() || !api.can('staff.assign') || verified.role!=='owner' ||
        [verified.actorId,verified.role,verified.dev].join('|')!==this.identity) throw revoked('身份已变化，请重新进入后台')
      if(!await confirm('确认调整权限？',name+' · '+ref+'\n原权限　'+before+'\n变更后　'+after+'\n备注　'+reason,
        this.data.stop?'确认停用':'确认授权',this.data.stop) || !current())return
      await api.write('staff.assign',approved)
      if(!current())return
      this.leaveStep()
      commit({items:[],cursor:null})
      toast('权限已更新')
      await this.reloadAfterWrite(commit)
    })
  }
}))

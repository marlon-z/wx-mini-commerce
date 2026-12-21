const cmTheme = require('../theme')
const api=require('../api')
const auditReason=require('../audit-reason')
const {isTimelineScene}=require('../../utils/timeline')
const exercise=require('./simulation')
const target=require('../../utils/cloud-target').target()
const handoff=require('../studio/handoff')
const bill=require('./bill')
const f=require('./format')
const orderSearch=require('./order-search')
const issues=require('./issues')
const refund=require('./refund')
const lifetime=require('./lifetime')
const changes=require('./changes')
const canResolve=role=>role==='owner'&&api.can('finance.resolve')
const canSubmitRefund=role=>role==='owner'&&target.dev===false&&!target.offline&&!exercise.enabled&&api.can('orders.submitRefund')
const route='/admin/commerce/index?section='
const dataset=e=>e.currentTarget.dataset
const toast=title=>wx.showToast({title,icon:'none'})
const top=()=>wx.pageScrollTo({scrollTop:0,duration:0})
const confirm=(title,content,confirmText='确认')=>new Promise(resolve=>wx.showModal({
  title,content,confirmText,confirmColor:cmTheme.primary,success:r=>resolve(r.confirm),fail:()=>resolve(false)
}))
const extra=require('./extensions')
const settings={orders:'订单明细',members:'会员档案',rights:'权益调整'}
const actions={check:'核对支付结果',refund:'登记退款',release:'关闭退款登记',upgrade:'升级会员',
  submitRefund:'发起退款',outcome:'确认核对结果',
  days:'补偿会员天数',revoke:'撤销人工授权',product:'编辑会员卡',publish:'发布商品版本',
  ...extra.actions,export:'导出收支明细',bill:'确认核对结果'}
const modes={
  check:exercise.reviewHint||'按微信返回的收款和退款结果核对本笔交易及权益，不会再次扣款。',
  outcome:'按确认时间入账，不会发起退款或改变会员权益。',
  refund:'这里只登记退款金额，实际退款请到对应渠道办理。',
  release:'仅限已核实申请失败或未提交平台。不会撤回已提交的渠道退款。',
  upgrade:require('../application').supportsPermanent===false?'定期会员顺延。':'定期会员顺延，永久会员立即生效。',
  days:'本次补偿独立记账。',
  ...extra.modes,
  revoke:'仅撤销选中的人工记录。原有订单、退款和其他有效权益保留。',
  publish:'请逐项核对平台上的道具编号、金额、固定时长和渠道。只影响后续可售范围。',
  export:bill.note,
  bill:'只保存核对摘要，账单明细和原文件不留存。重新查看差异时请再次导入原账单。'
}
const reportTypes=['all','paid','refund','unknown']
const reportTabs=[{key:'byDay',title:'日报'},{key:'byMonth',title:'月报'},{key:'byChannel',title:'渠道'},{key:'byCard',title:require('../../utils/commerce-options').itemLabel}]
const empty={items:[],cursor:null,order:null,person:null,analysis:null,lifetime:null,stats:null,policy:null,invoice:null,form:null,
  pageNo:1,building:false,progress:0,hours:false,first:'00:00',last:'23:59',editing:false,retrying:false,formTitle:'',editingNote:'',error:'',q:'',preset:7,periods:orderSearch.periods,expanded:false,selected:0,group:'byDay',more:false}
Page({
  ...extra.methods,
  exerciseTrade:exercise.exerciseTrade,
  buildLifetime:lifetime.buildLifetime,
  data:{cmTheme,...empty,exercise:exercise.enabled,shield:true,busy:false,loading:true,section:'orders',tabs:[],memberMode:false,reportTabs,role:'',title:'交易',today:''},
  onLoad(raw){
    if(wx.hideShareMenu)wx.hideShareMenu({menus:['shareAppMessage','shareTimeline'],fail(){}})
    this.input=handoff.take(raw)
    this.seq=0
    this.revision=changes.revision()
    this.filters={}
    this.unconfirmed=null
    this.selectedFile=null
    this.isVisible=false
    this.prepared=false
    bill.clearExpired()
  },
  async onShow(){
    const auth=++this.seq
    this.isVisible=true
    this.setData({shield:true})
    try{
      if(isTimelineScene())throw Error('请在小程序内打开管理后台')
      const profile=await api.profile()
      if(!this.valid(auth))return
      const role=profile.role
      const raw=this.input||{}
      const options=raw.section==='payments'?{...raw,section:'refunds',type:raw.type||'paid'}:raw
      const memberMode=f.memberSections.includes(options.section)
      const tabs=f.tabs(api.can,f.links,k=>memberMode===f.memberSections.includes(k))
      if(!tabs.length)throw Error('当前账号没有此栏目权限')
      if(this.prepared&&(this.actor!==profile.actorId||this.data.role!==role||!tabs.some(tab=>tab.key===this.data.section))){
        throw Error('权限已变化，请重新进入')
      }
      this.actor=profile.actorId
      if(!api.can('finance.lifetime')){this.totals=null;this.setData({lifetime:null})}
      this.setData({shield:false,tabs,role,memberMode,today:f.date(Date.now()),canEdit:api.can('products.save'),
        canPublish:api.can('products.publish'),...extra.capabilities(api.can),canAdjust:api.can('members.adjust'),
        canExport:api.can('finance.export'),exportCaption:bill.caption,canImport:api.can('finance.import'),canCheck:api.can('orders.check'),
        canSubmitRefund:canSubmitRefund(role),canRelease:api.can('orders.release'),canResolve:canResolve(role),showMembers:api.can('members.detail')})
      if(this.restoreScroll&&this.prepared){
        const previous=this.restoreScroll
        this.restoreScroll=0
        const restore=()=>wx.pageScrollTo({scrollTop:previous,duration:0})
        if(wx.nextTick)wx.nextTick(restore)
        else restore()
      }
      if(this.data.form?.mode==='export'&&!api.can('finance.export')){
        this.changed=false
        this.setData({form:null,editing:false,error:'导出权限已变化，请重新进入'})
      }
      if((issues.isResolution(this.data.form?.mode)&&!canResolve(role))||
        (this.data.form?.mode==='submitRefund'&&!canSubmitRefund(role))){
        this.unconfirmed=null
        this.changed=false
        this.setData({form:null,editing:false,retrying:false,error:'处理权限已变化，请重新进入'})
      }
      if(this.selectedFile&&!this.data.busy){
        await this.compareFile()
      }else if(!this.prepared){
        this.prepared=true
        await this.select(tabs.some(t=>t.key===options.section)?options.section:tabs[0].key,options)
      }else if(this.data.section==='orders'&&!this.data.editing&&!this.data.busy&&!this.data.queryChanged&&!this.data.loading){
        // Another device can refund an order while this page is in the background.
        await this.load(false,false,true)
      }else if(!this.data.editing&&!this.data.busy&&(this.data.loading||this.reviewChanged()||
        this.data.section==='refunds'&&this.data.lifetime?.loading))await this.load()
    }catch(err){
      if(!this.valid(auth))return
      this.prepared=false;this.target=null;this.billRows=null;this.input={};this.actor=null;this.totals=null;this.selectedFile=null;this.unconfirmed=null
      this.setData({...empty,loading:false,tabs:[],role:'',error:err.message||'无法进入',shield:false})
    }
  },
  valid(seq){return this.isVisible&&this.seq===seq},
  reviewChanged(){
    return ['orders','refunds'].includes(this.data.section)&&this.revision!==changes.revision()
  },
  onHide(){this.stop=true;this.restoreScroll=this.scroll||0;this.isVisible=false;this.seq++;this.setData({shield:true})},
  onUnload(){this.totals=null;this.isVisible=false;this.seq++;this.unconfirmed=null;this.selectedFile=null;this.target=null;this.input=null;this.billRows=null;this.filters={}},
  async onPullDownRefresh(){
    try{
      if(this.data.busy||this.data.loading||this.data.editing)return
      this.force=true
      await this.retry()
    }finally{wx.stopPullDownRefresh()}
  },
  onPageBack(){
    if(this.data.busy)return toast('请等待当前操作完成')
    if(this.data.editing)return this.dismiss()
    api.back()
  },
  async select(section,opts={}){
    if(!this.data.tabs.some(t=>t.key===section))return
    const now=Date.now(),end=Number(opts.to)||f.midnight(now)+f.DAY
    const detail=opts.detail===true
    const q=typeof opts.q==='string'?opts.q.trim():''
    this.filters={filter:opts.filter||''}
    this.pages=[null]
    this.billRows=null
    this.target=section==='orders'?{orderId:opts.orderId||opts.id||'',tradeId:opts.tradeId||''}:
      opts.orderId?{orderId:opts.orderId}:q?{q}:opts.subject?{subject:opts.subject}:null
    const type=section==='refunds'&&!reportTypes.includes(opts.type)?'all':opts.type||'all'
    const people=['members','rights'].includes(section)
    const isDetail=section==='orders'?!!this.target.orderId:detail||!!(q&&people||people&&this.target)
    const hasDate=section==='orders'?this.data.role!=='support':!!(opts.from||opts.to||opts.filter==='new'||section==='refunds')
    const dates=section==='orders'?orderSearch.dates(opts,now):{from:f.date(Number(opts.from)||end-7*f.DAY),to:f.date(end-1)}
    this.setData({...empty,section,type,title:isDetail?settings[section]:people?'会员管理':f.links[section][0],
      filters:f.filters(people?'members':section,this.filters),detail:isDetail,people,hasDate,
      canBuild:api.can(people?'members.rollup':'finance.rollup'),q:isDetail?'':q,...dates,
      expanded:!!opts.filter,loading:true,allowList:this.data.role!=='support',queryChanged:false})
    top()
    return this.load()
  },
  switchTab(e){
    if(this.data.busy||this.data.editing)return
    const next=dataset(e).key
    const keep=['orders','refunds'].includes(next)&&['orders','refunds'].includes(this.data.section)&&this.data.hasDate
    return this.select(next,keep?orderSearch.period(this.data):{})
  },
  period(){
    const {from,to,first,last,hours}=this.data
    return hours?f.interval(from,to,first,last):f.interval(from,to)
  },
  toggleHours(){
    if(this.data.busy||this.data.loading)return
    this.setData({hours:!this.data.hours})
    if(!this.data.hours)return this.load()
  },
  clockChanged(e){
    if(this.data.busy||this.data.loading)return
    const name=dataset(e).name
    if(!['first','last'].includes(name))return
    const patch={[name]:e.detail.value}
    this.setData(patch)
    if(this.period().from>=this.period().to){
      this.billRows=null
      this.setData({error:'结束时间须晚于开始时间',invoice:null,analysis:null,items:[],cursor:null})
      return
    }
    return this.load()
  },
  query(){
    const {section,hasDate,q,type}=this.data
    return {...this.filters,...(hasDate?this.period():{}),q:q.trim(),type,section}
  },
  retry(){
    if(!this.prepared||this.data.shield)return this.onShow()
    return this.load()
  },
  next(){if(!this.data.loading&&this.data.cursor)return this.load(true)},
  previous(){
    if(!this.data.loading&&this.pages.length>1)return this.load(false,true)
  },
  stopBuild(){this.stop=true},
  async build(){
    if(this.data.busy||this.data.loading||this.data.editing||!this.data.canBuild)return
    const stamp=this.seq,record=this.data.analysis||this.data.stats,query=this.query()
    if(!record?.token)return
    this.stop=false
    this.setData({busy:true,building:true,error:'',progress:record.scanned||0})
    const action=this.data.people?'members.rollup':'finance.rollup'
    let token=record.token,done=false
    try{
      // A foreground batch is finite. Pausing the page leaves a durable
      // checkpoint that the next authorized visit can resume.
      for(let i=0;i<5&&this.valid(stamp)&&!this.stop&&!done;i++){
        const r=await api.write(action,{...query,token})
        token=r.token
        done=r.done
        if(!this.valid(stamp))break
        this.setData({progress:r.scanned})
      }
      if(this.valid(stamp))toast(done?'汇总完成':'已保存进度，可继续')
    }catch(err){
      if(this.valid(stamp))this.fail(err)
      return
    }finally{
      this.setData({building:false,busy:false})
    }
    if(this.valid(stamp))await this.load()
  },
  async moreCases(){
    const caseCursor=this.data.analysis?.caseCursor, stamp=this.seq
    if(!caseCursor||this.data.busy||this.data.loading)return
    this.setData({busy:true})
    try{
      const r=await api.call('finance.cases',{caseCursor})
      if(!this.valid(stamp))return
      this.setData({'analysis.reservations':r.reservations.map(x=>({...x,amount:f.money(x.outstanding),when:f.time(x.createdAt)})),
        'analysis.olderCases':r.olderCases,'analysis.caseCursor':r.caseCursor||null})
    }catch(err){if(this.valid(stamp))this.fail(err)}
    finally{this.setData({busy:false})}
  },
  async load(append=false,previous=false,refreshPage=false){
    if(!this.isVisible||this.data.busy||this.data.editing||this.data.shield)return
    const stamp=++this.seq
    const revision=changes.revision()
    const {section,cursor,detail,allowList,people}=this.data
    const pages=refreshPage?this.pages:append?[...this.pages,cursor]:previous?this.pages.slice(0,-1):[null]
    const priorCases=section==='refunds'?this.data.analysis:null
    if(!append)this.billRows=null
    this.setData({loading:true,error:'',queryChanged:false,...(append||refreshPage?{}:{cursor:null,items:[],analysis:null,stats:null,invoice:null,order:null,person:null,policy:null})})
    try{
      const p=this.query()
      if(this.reviewChanged()){p.refresh=true;p.afterReview=true}
      if(pages[pages.length-1])p.cursor=pages[pages.length-1]
      if(this.force){p.refresh=true;this.force=false}
      let result={}
      if(detail&&section==='orders'){
        const target=this.target
        const data=await api.call('orders.detail',{orderId:target.orderId})
        result.order=f.orderDetail(data,target.tradeId)
        if(refreshPage && this.data.order?.id===data.id){
          for(const t of result.order.trades){
            const previousTrade=this.data.order.trades.find(x=>x.tradeId===t.tradeId)
            if(previousTrade)Object.assign(t,{expanded:previousTrade.expanded,refundExpanded:previousTrade.refundExpanded})
          }
        }
      }else if(detail&&people){
        result.person=f.personDetail(await api.call('members.detail',this.target))
      }else if(section==='products'){
        result.items=f.catalog(await api.call('products.list',{}))
      }else if(Object.prototype.hasOwnProperty.call(extra.links,section)){
        Object.assign(result,await extra.load(section,api,f.time))
      }else if(section==='refunds'){
        lifetime.loadFinance(this,p,stamp)
        let data=await api.call('finance.report',p)
        if(!this.valid(stamp))return
        const cleared=p.type==='unknown'&&!data.truncated&&data.unknownCount===0
        if(cleared){
          // The pending tab disappears with the last case. Its cursor is no
          // longer valid, but keep the operator's selected date range.
          pages.splice(0,pages.length,null)
          const {cursor,...first}=p
          data=await api.call('finance.report',{...first,type:'all'})
        }
        const r=f.report(data)
        result={type:cleared?'all':p.type,items:r.items,cursor:r.cursor,analysis:{...r,items:[],...(pages.length>1&&priorCases?
          {reservations:priorCases.reservations,olderCases:priorCases.olderCases,caseCursor:priorCases.caseCursor||null}:{})}}
      }else if(allowList||p.q){
        if(section==='orders')Object.assign(p,orderSearch.lookup(p.q,allowList,p))
        const r=await api.call(people?'members.list':'orders.list',p)
        if(!this.valid(stamp))return
        if (people) result={items:r.items.map(f.person),cursor:r.cursor,stats:f.people({...r,items:[]})}
        else result={items:orderSearch.results(r,p).map(f.order),cursor:r.cursor}
      }
      if(!this.valid(stamp))return
      this.revision=revision
      this.pages=pages
      this.setData({...result,pageNo:pages.length,loading:false})
      if(append||previous)top()
    }catch(err){if(this.valid(stamp))this.fail(err)}
  },
  go(section,data){handoff.go(route+section,data)},
  openOrder(e){const {id,trade}=dataset(e);this.go('orders',{orderId:id,tradeId:trade||'',detail:true})},
  openMember(e){
    const {id,subject}=dataset(e)
    this.go(this.data.section==='rights'?'rights':'members',id?{orderId:id}:{subject})
  },
  inputQuery(e){
    const q=e.detail.value
    // A cursor must never be used with a different search term.
    if(this.data.section==='orders'){
      this.pages=[null]
      this.setData({q,queryChanged:true,cursor:null,pageNo:1,items:[],error:''})
    }else this.setData({q})
  },
  search(){
    if(this.data.loading)return
    const q=this.data.q.trim()
    if(this.data.people&&q)return this.go(this.data.section,{q,detail:true})
    return this.load()
  },
  reset(){return this.select(this.data.section)},
  toggleMore(){this.setData({expanded:!this.data.expanded})},
  setPeriod(e){
    if(this.data.busy||this.data.loading)return
    const patch=orderSearch.select(dataset(e).days)
    this.setData(patch)
    if(patch.preset)return this.load()
  },
  fail(err){
    if(['DENIED','DISABLED','STALE_SESSION','FORBIDDEN'].includes(err.code)){
      this.prepared=false;this.input={};this.target=null;this.billRows=null;this.actor=null;this.totals=null;this.seq++;this.unconfirmed=null;this.selectedFile=null
      this.setData({...empty,loading:false,busy:false,role:'',tabs:[],error:'权限已变化，请重新进入'})
      return
    }
    this.setData({loading:false,error:err.message||'操作未完成，请重试'})
  },
  filter(e){
    if(this.data.busy)return
    const filter=this.data.filters[Number(dataset(e).idx)]
    this.filters[filter.name]=filter.keys[Number(e.detail.value)]
    this.setData({filters:f.filters(this.data.people?'members':this.data.section,this.filters),
      hasDate:!!(this.filters.dateField||this.filters.filter==='new'||this.data.hasDate)})
    this.load()
  },
  dateChanged(e){
    if(this.data.busy||this.data.loading)return
    const {name}=dataset(e)
    const text=e.detail.value
    this.setData({...orderSearch.choose(name,text,this.data),hasDate:true})
    return this.load()
  },
  reportType(e){
    if(this.data.busy||this.data.loading)return
    const type=dataset(e).type
    if(!reportTypes.includes(type))return
    this.setData({type})
    if(type==='unknown')top()
    return this.load()
  },
  reportGroup(e){this.setData({group:dataset(e).key})},
  expandTrade(e){
    const i=Number(dataset(e).idx)
    this.setData({['order.trades['+i+'].expanded']:!this.data.order.trades[i].expanded})
  },
  toggleRefundDetails(e){
    const i=Number(dataset(e).idx)
    const trade=this.data.order?.trades[i]
    if(!trade||this.data.shield||this.data.busy||this.data.loading)return
    this.setData({['order.trades['+i+'].refundExpanded']:!trade.refundExpanded})
  },
  async copy(e){
    const {trade,field}=dataset(e)
    try{
      const stamp=this.seq
      const value=await api.call('orders.copy',{field,tradeId:trade||'',orderId:this.data.order.id})
      if(this.valid(stamp))await api.copy(value.text)
    }catch(err){this.fail(err)}
  },
  openForm(mode,values={}){
    if(this.data.busy||this.data.loading||this.data.editing||!actions[mode])return
    this.returnScroll=this.scroll||0
    const formTitle=mode==='check'&&values.checkLabel||actions[mode]
    this.setData({editing:true,formTitle,editingNote:modes[mode]||'',form:{count:'',amount:'',verified:false,...values,mode,reason:''},error:''})
    top()
  },
  onPageScroll(e){this.scroll=e.scrollTop},
  async dismiss(skip=false){
    if(this.data.busy)return
    const refresh=this.unconfirmed?.action==='orders.submitRefund'
    if(skip!==true&&!refresh&&this.changed&&!await confirm('放弃修改？','尚未提交的内容将丢失。','放弃修改'))return
    this.changed=false
    this.unconfirmed=null
    this.setData({editing:false,retrying:false,form:null,error:''})
    if(refresh)return this.load()
    wx.pageScrollTo({scrollTop:this.returnScroll||0,duration:0})
  },
  edit(e){
    const field=dataset(e).field
    if(!/^[a-zA-Z]+$/.test(field))return
    if(this.data.form?.mode==='submitRefund'){
      if(this.data.busy||this.data.retrying||!['amount','reason','refundReason'].includes(field))return
      if(field==='amount'){
        const amount=e.detail.value
        this.changed=true
        return this.setData({'form.amount':amount,'form.refundAmountText':refund.amountText(amount,this.data.form.maxRefund),error:''})
      }
      if(field==='refundReason'){
        const value=String(e.detail.value)
        if(!/^[0-5]$/.test(value))return
        this.changed=true
        return this.setData({'form.refundReason':value,error:''})
      }
    }
    if(issues.isResolution(this.data.form?.mode)){
      const {busy,retrying,form}=this.data
      if(busy||retrying)return
      const value=e.detail.value
      if(field==='outcome'){
        if(!form.options.some(o=>o.key===value&&!o.disabled))return
        this.changed=true
        return this.setData({'form.outcome':value,'form.amount':'','form.verified':false,error:''})
      }
      if(field==='amount'){
        if(form.outcome!=='refunded'||form.refundText)return
        this.changed=true
        return this.setData({'form.amount':value,'form.verified':false,error:''})
      }
      if(!['verified','reason'].includes(field))return
    }
    this.changed=true
    this.setData({['form.'+field]:e.detail.value,error:''})
  },
  clearDate(e){this.changed=true;this.setData({['form.'+dataset(e).field]:''})},
  toggleAdvanced(){
    if(this.data.busy||this.data.form?.mode!=='product')return
    this.setData({'form.advanced':!this.data.form.advanced})
  },
  toggleHistory(e){
    const index=Number(dataset(e).idx)
    if(this.data.section!=='products'||!this.data.items[index])return
    this.setData({['items['+index+'].details']:!this.data.items[index].details})
  },
  async chooseUpgrade(){
    const {person,canAdjust,busy,editing,loading}=this.data
    if(!canAdjust||busy||editing||loading||!person?.trusted||person.permanent)return
    const seq=this.seq,actor=this.actor
    const ready=()=>this.valid(seq)&&!this.data.shield&&actor===this.actor&&this.data.person?.id===person.id
    if(!ready())return
    this.setData({busy:true,choosingCard:true,error:''})
    let selected
    try{
      const {items}=await api.call('members.upgrades')
      if(!ready())return
      if(!items.length)return toast('暂无在售会员卡')
      const index=await new Promise(resolve=>wx.showActionSheet({
        itemList:items.map(item=>item.title+' · '+item.duration),
        success:r=>resolve(r.tapIndex),fail:()=>resolve(-1)
      }))
      selected=items[index]
    }catch(err){if(ready())this.fail(err)}
    finally{this.setData({busy:false,choosingCard:false})}
    if(selected&&ready())this.openForm('upgrade',{cardId:selected.id,cardStamp:selected.stamp,
      grantText:'发放'+selected.title+' · '+selected.duration})
  },
  action(e){
    const {mode,idx,key}=dataset(e)
    const {person,order}=this.data
    if(mode==='submitRefund'){
      const trade=order?.trades[Number(idx)]
      if(!this.isVisible||this.data.shield||!canSubmitRefund(this.data.role)||!refund.canSubmit(trade))return
      return this.openForm(mode,refund.form(order,trade))
    }
    if(order){
      const t=order.trades[Number(idx)]
      if(!t)return
      if(issues.isResolution(mode)){
        const gap=issues.gapOf(t,key,mode)
        if(!gap||!canResolve(this.data.role))return
        return this.openForm(mode,issues.form(t,gap))
      }
      if(mode==='check'&&t.checkLabel==='')return
      this.openForm(mode,{tradeId:t.tradeId,recordId:t.recordId,cap:t.maxText,maxRefund:t.maxRefund,hint:t.aftersale,
        checkLabel:t.checkLabel||'',checkHint:t.checkHint||''})
    }else if(person){
      if(mode==='upgrade')return this.chooseUpgrade()
      const r=mode==='revoke'?person.adjustments[Number(idx)]:null
      this.openForm(mode,{grantId:r?r.id:'',grantText:r?r.label+' · '+r.when:''})
    }else this.openForm(mode)
  },
  card(e){
    const {idx,history,mode}=dataset(e)
    const item=this.data.items[Number(idx)]
    const source=history!=null?item.history[Number(history)].value:item.draft?item.draft.value:item
    const {id,title,description,days,rank,enabled,recommended}=source
    const {productId,priceYuan,start,end,effective,wxEnabled,iosEnabled}=item.lockTerms&&mode==='product'?item.current:source
    this.openForm(mode,{id,title,description,days,productId,rank,priceYuan,start,end,effective:effective>this.data.today?effective:'',
      lockTerms:!!item.lockTerms,
      enabled,wxEnabled,iosEnabled,recommended,stamp:item.stamp,revision:item.draft?item.draft.revision:0,
      previous:item.current.title+' · '+item.current.priceText,advanced:!productId||history!=null})
  },
  async importBill(){
    if(this.data.busy||this.data.loading)return
    this.billRows=null
    this.setData({busy:true,error:'',invoice:null})
    try{
      const chosen=await bill.choose()
      if(!chosen)return
      this.selectedFile=chosen
      if(this.isVisible&&!this.data.shield)await this.compareFile()
    }catch(err){this.fail(err)}
    finally{this.setData({busy:false})}
  },
  async compareFile(){
    const chosen=this.selectedFile, actor=this.actor
    this.selectedFile=null
    if(!chosen||!this.isVisible||!api.can('finance.compare'))return
    this.setData({busy:true})
    try{
      const q=this.period()
      const data=await api.call('finance.compare',{...q,rows:chosen.rows})
      if(!this.isVisible||actor!==this.actor)return
      const {differences,totals,...summary}=data
      this.billRows={rows:chosen.rows,period:q,start:0,differences}
      this.setData({invoice:{...summary,totals,mapping:chosen.mapping,assumed:chosen.assumed,
        page:1,pages:Math.ceil(data.total/20),differences:differences.slice(0,20),
        actual:f.signedMoney(totals.paid),returned:f.signedMoney(totals.refund,true),settled:f.money(totals.settled),fee:f.money(totals.fee)}})
    }catch(err){this.fail(err)}
    finally{this.setData({busy:false})}
  },
  async differencePage(e){
    const {invoice,busy,loading}=this.data
    const file=this.billRows,step=Number(dataset(e).step)
    if(busy||loading||!invoice?.summaryOnly||!file||![-1,1].includes(step))return
    const page=invoice.page+step,offset=(page-1)*20
    if(page<1||page>invoice.pages)return
    const block=Math.floor(offset/100)*100
    if(block!==file.start){
      const seq=this.seq
      this.setData({busy:true,error:''})
      try{
        const data=await api.call('finance.compare',{...file.period,rows:file.rows,start:block,token:invoice.token})
        if(!this.valid(seq)||this.billRows!==file)return
        if(data.token!==invoice.token||data.start!==block)throw Error('核对结果已变化，请重新导入账单')
        file.start=block
        file.differences=data.differences
      }catch(err){if(this.valid(seq))this.fail(err);return}
      finally{this.setData({busy:false})}
    }
    const i=offset-file.start
    this.setData({invoice:{...invoice,page,differences:file.differences.slice(i,i+20)}})
    wx.pageScrollTo({selector:'#bill-differences',duration:0})
  },
  async submit(){
    if(this.data.busy||!this.data.form)return
    const {form:v,invoice,order}=this.data
    const mode=v.mode,seq=this.seq
    this.setData({busy:true,error:''})
    try{
      // A lost response must replay the original payload, preview version and
      // request ID. Re-previewing after a committed grant could grant twice.
      if(this.unconfirmed)return await this.commit()
      const operation=this.data.formTitle||actions[mode]
      const reason=mode==='product'?'':auditReason(v.reason,operation)
      let action='',payload={reason},prompt='',title=operation
      if(['days','upgrade','revoke',...extra.memberActions].includes(mode)){
        payload={...this.target,...payload,mode,...(mode==='upgrade'?
          {cardId:v.cardId,cardStamp:v.cardStamp}:{count:Number(v.count),grantId:v.grantId})}
        const plan=await api.call('members.preview',payload)
        payload.version=plan.version
        action='members.adjust'
        const after=f.person(plan.after),before=f.person(plan.before)
        prompt=plan.user+'\n'+before.title+' · '+before.until+(before.active?' · '+before.sourceText:'')+'\n变更为 '+after.title+' · '+after.until
        if(mode==='upgrade'){
          title='确认发放会员卡'
          prompt+='\n发放'+plan.cardTitle+' · '+plan.duration
          if(plan.days&&before.active)prompt+='，原卡到期后接续'
        }
        if(mode==='days')prompt+='\n增加 '+v.count+' 天'
        if(extra.summary)prompt+=extra.summary(plan)
        prompt+='\n收费 ¥0.00，退款 ¥0.00'
      }else if(issues.isResolution(mode)){
        if(!canResolve(this.data.role))throw Error('处理权限已变化，请重新进入')
        const resolution=issues.resolve(order,v,reason)
        action='finance.resolve'
        payload=resolution.payload
        prompt=resolution.prompt
      }else if(mode==='submitRefund'){
        if(this.data.shield||!canSubmitRefund(this.data.role))throw Error('退款权限已变化，请重新进入')
        const request=refund.prepare(order,v,reason)
        action='orders.submitRefund'
        payload=request.payload
        prompt=request.prompt
        title='确认退款 '+f.money(payload.amount)
      }else if(['check','refund','release'].includes(mode)){
        payload={...payload,orderId:order.id,tradeId:v.tradeId,version:order.version,recordId:v.recordId}
        if(mode==='refund'){
          payload.amount=bill.cents(v.amount)
          if(!(payload.amount>0))throw Error('请输入大于 0 的退款金额')
          if(payload.amount>v.maxRefund)throw Error('退款金额超过可登记金额')
        }
        action='orders.'+mode
        prompt=v.tradeId+'\n'+(mode==='refund'?'登记 '+f.money(payload.amount)+'\n':'')+modes[mode]
      }else if(mode==='product'||mode==='publish'){
        const price=bill.cents(v.priceYuan)
        payload={...payload,id:v.id,stamp:v.stamp,revision:v.revision}
        if(mode==='product'){
          action='products.save'
          payload.value={price,title:v.title,description:v.description,rank:Number(v.rank),days:v.days,productId:v.productId,
            recommended:v.recommended,enabled:v.enabled,wxEnabled:v.wxEnabled,iosEnabled:v.iosEnabled,
            startsAt:v.start?f.start(v.start):0,endsAt:v.end?f.start(v.end)+f.DAY:0,effectiveAt:v.effective?f.start(v.effective):0}
        }else {
          action='products.publish'
          payload={...payload,price,productId:v.productId,verified:v.verified}
        }
        prompt=v.previous+'\n变更为 '+v.title+' · '+f.money(price)+'\n'+v.productId+'\n'+(v.enabled?'允许销售':'停售')+' · '+(v.effective||'立即生效')
      }else if(Object.prototype.hasOwnProperty.call(extra.actions,mode)){
        const change=extra.submit(v,reason)
        action=change.action
        payload=change.payload
        prompt=change.prompt
      }else if(mode==='export'){
        if(!api.can('finance.export'))throw Error('没有明细导出权限')
        if(!await confirm(title,modes.export,'生成明细')||!this.isVisible)return
        const actor=this.actor,seq=this.seq
        const authorized=()=>this.valid(seq)&&!this.data.shield&&actor===this.actor&&api.can('finance.export')
        const data=await api.call('finance.export',{...this.query(),reason})
        if(!data.items.length)throw Error('该期间暂无可导出的明细')
        if(!this.isVisible)return
        await bill.deliver(bill.csv(data.items,f.time),authorized)
        this.setData({busy:false})
        return this.dismiss(true)
      }else if(mode==='bill'){
        action='finance.import'
        if(!invoice?.summaryOnly||!this.billRows||invoice.completed)throw Error('请重新导入账单')
        payload={...payload,...this.billRows.period,token:invoice.token,rows:this.billRows.rows,confirmed:v.verified}
        if(!v.verified)throw Error('请确认币种与列映射')
        prompt='核对 '+invoice.count+' 行，共 '+invoice.total+' 项差异。\n'+modes.bill
      }
      if(reason&&reason!==operation)prompt+='\n备注　'+reason
      if(!action||!this.isVisible||!await confirm(mode==='product'?'保存商品草稿':title,prompt,mode==='submitRefund'?'确认退款':'确认')||!this.isVisible)return
      if(mode==='submitRefund'&&(!this.valid(seq)||this.data.shield||!canSubmitRefund(this.data.role)))return
      if(issues.isResolution(mode)&&(!this.valid(seq)||this.data.shield||this.data.form?.key!==v.key))return
      this.unconfirmed={action,payload,token:api.requestId(),actor:this.actor,mode,invoice}
      await this.commit()
    }catch(err){this.fail(err)}
    finally{this.setData({busy:false})}
  },
  async runCheck(taskId,isRefund=false){
    if(isRefund&&(!canSubmitRefund(this.data.role)||!taskId||this.data.shield||!this.isVisible))return '请重新进入订单查看退款'
    if(target.dev)return '已排队，稍后查看'
    if(!isRefund&&(!api.can('orders.check')||!taskId||this.data.shield||!this.isVisible))return '请重新进入订单核对'
    try{
      const data={action:'checkPaymentTask',taskId}
      const result=target.invoke?await target.invoke('order',data):
        (await wx.cloud.callFunction({name:target.order,config:{env:target.env},data})).result
      if(isRefund)return refund.resultMessage(result)
      if(result?.status==='completed')return '交易核验已执行'
      if(result?.status==='queued')return '暂未确认，请稍后继续核对'
      if(result?.error==='DENIED')return '请核对管理权限'
    }catch(_){return '结果待确认，请刷新订单'}
    return '核对未完成，请刷新订单'
  },
  // List responses never contain task IDs. Resolve the tapped order only,
  // without storing payment details in the list or creating another request.
  async queryRefund(e){
    const {id}=dataset(e)
    const {section,detail,items,order,busy,loading,editing,shield}=this.data
    if(!this.isVisible||shield||busy||loading||editing||section!=='orders'||!id)return
    const row=detail?order:items.find(item=>item.id===id)
    if(row?.id!==id||!row.refunding)return
    const stamp=this.seq
    this.setData({busy:true,queryingRefund:id})
    let notice=''
    try{
      if(canSubmitRefund(this.data.role)){
        const data=detail?order:await api.call('orders.detail',{orderId:id})
        if(!this.valid(stamp)||data.id!==id)return
        // A queued command may still be waiting for its first submission.
        // Tapping the status must never dispatch it.
        const tasks=new Set(data.trades.filter(t=>refund.canQuery(t)&&t.refundState!=='queued').map(t=>t.refundTaskId))
        for(const taskId of tasks){
          if(!this.valid(stamp))return
          notice=await this.runCheck(taskId,true)
        }
        if(tasks.size)changes.markChanged()
      }
    }catch(err){
      if(this.valid(stamp))this.fail(err)
      return
    }finally{this.setData({busy:false,queryingRefund:''})}
    if(!this.valid(stamp))return
    await this.load(false,false,true)
    if(this.valid(stamp+1)&&!this.data.error&&notice&&
      (detail?this.data.order:this.data.items.find(item=>item.id===id))?.refunding)toast(notice)
  },
  continueRefund(e){return this.continueCheck(e,true)},
  async continueCheck(e,isRefund=false){
    const {busy,loading,editing,order,role,shield}=this.data
    if(!this.isVisible||shield||target.dev||busy||loading||editing)return
    const row=order?.trades[Number(dataset(e).idx)]
    if(isRefund){
      if(!canSubmitRefund(role)||!refund.canQuery(row))return
    }else{
      if(!api.can('orders.check')||!row?.checkId)return
      if(row.retryAt>Date.now())return toast('可于 '+f.time(row.retryAt)+' 后重试')
    }
    const seq=this.seq
    this.setData({busy:true})
    let message
    try{message=await this.runCheck(isRefund?row.refundTaskId:row.checkId,isRefund)}
    finally{this.setData({busy:false})}
    changes.markChanged()
    if(!this.valid(seq))return
    toast(message)
    await this.load()
  },
  async commit(){
      const {action,payload,token,actor,mode,invoice}=this.unconfirmed
      if(!this.isVisible||this.data.shield||this.actor!==actor)return
      let result
      try{
        if(action==='finance.resolve'&&!canResolve(this.data.role))throw Error('处理权限已变化，请重新进入')
        if(action==='orders.submitRefund'&&!canSubmitRefund(this.data.role))throw Error('退款权限已变化，请重新进入')
        result=await api.write(action,payload,token)
      }catch(err){
        if(['UNKNOWN_RESULT','UNAVAILABLE','BUSY'].includes(err.code)){
          this.setData({retrying:true,error:mode==='submitRefund'?'退款结果待确认。请核对原操作，勿重复退款。':'尚未确认结果。请核对原操作，避免重复提交。'})
          return
        }
        this.unconfirmed=null
        this.setData({retrying:false})
        throw err
      }
      if(this.actor!==actor)return
      this.unconfirmed=null
      const checked=mode==='check'?await this.runCheck(result.id):''
      const refundMessage=mode==='submitRefund'?(result?.queued&&result.id?
        await this.runCheck(result.id,true):refund.resultMessage(result)):''
      if(action==='finance.resolve'||action.startsWith('orders.')){
        changes.markChanged()
        if(this.target?.orderId===payload.orderId)this.target.tradeId=payload.tradeId
      }
      if(this.actor!==actor)return
      this.setData({busy:false})
      await this.dismiss(true)
      if(mode==='bill'){
        this.setData({invoice:{...invoice,completed:result.completed}})
        toast('已确认核对结果')
      }else{
        const messages={check:checked,submitRefund:refundMessage,product:'草稿已保存',refund:'已登记，待平台办理',outcome:'已确认核对结果'}
        toast(messages[mode]||'已保存')
        if(this.isVisible)await this.load()
        else this.setData({loading:true})
      }
  }
})

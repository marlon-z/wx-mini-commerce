const {screen,api,go,date,stamp,toast,scroll}=require('./page')
const orderSearch=require('../commerce/order-search')
const app=require('../application')
const scopes = [
  ['auto','自动识别','studio.search'],['orders','交易编号','orders.list'],['members','用户 ID','members.detail'],
  ...app.searchScopes
]
const names = Object.fromEntries(scopes.map(([id,name])=>[id,name]))
const orderScope=kind=>kind==='auto'||kind==='orders'
// Preserve exact matches from other modules without a second order lookup.
const maybeOther=q=>!/^M(?:[a-f0-9]{30}|\d{8}(?:-\d{6}-[A-Z0-9]{6}(?:-\d{2})?)?)$/.test(q) &&
  (q==='first'||/^[\w-]{12,64}$/.test(q)||/^[A-F0-9]{8}$/.test(q)||/^[A-Z][\w-]{5,47}$/.test(q))
Page(screen({
  title:'全局查找',permission:'studio.search',
  data:{kind:'auto',kinds:[],value:'',items:[],searched:false,today:'',from:'',to:'',
    periods:orderSearch.periods,preset:7,allowList:false,cursor:null,pageNo:1},
  ready(first) {
    this.setData({kinds:scopes.filter(x=>api.can(x[2])).map(([id,label])=>({id,label})),today:date(Date.now()),
      allowList:api.can('finance.report')&&api.can('orders.list'),
      ...(first?orderSearch.dates(this.params):{})})
  },
  resetPrivate() { this.submitted='';this.pages=[null] },
  reset(patch) {
    if (this.data.loading || this.data.busy) return
    this.resetPrivate()
    this.setData({items:[],searched:false,error:'',cursor:null,pageNo:1,...patch})
  },
  setKind(e) { this.reset({kind:e.currentTarget.dataset.id}) },
  change(e) { this.reset({value:e.detail.value}) },
  setPeriod(e){
    const patch=orderSearch.select(e.currentTarget.dataset.days)
    if(!patch.preset)return this.setData(patch)
    return this.periodChanged(patch)
  },
  dateChanged(e){
    return this.periodChanged(orderSearch.choose(e.currentTarget.dataset.name,e.detail.value,this.data))
  },
  periodChanged(patch){
    if(this.data.loading||this.data.busy)return
    const refresh=this.data.searched
    const last=this.submitted
    this.reset(patch)
    if(refresh){this.submitted=last;return this.refresh(true)}
  },
  clear() { this.reset({value:''}) },
  paste() {
    if (this.data.locked || this.data.loading) return
    const seq=this.sequence
    wx.getClipboardData({
      success:r=>{
        if (!this.valid(seq)) return
        const value=(r.data||'').trim()
        if (!value || value.length>100 || !/^[\w.:-]+$/.test(value)) return toast('请仅粘贴编号或单号片段')
        this.reset({value})
      },
      fail:()=>{ if(this.valid(seq))toast('请在输入框长按粘贴') }
    })
  },
  run() {
    const {kind,value,allowList}=this.data
    if(!value.trim() && !(allowList&&orderScope(kind))) return toast('请输入需要查找的编号')
    this.reset({})
    return this.refresh(true)
  },
  async load(commit,forced,current) {
    if(!forced)return
    const {kind,value,allowList}=this.data
    const q=value.trim()||this.submitted||''
    if(allowList&&orderScope(kind))return this.orderResults(commit,current,[null],q)
    if(!q)return
    const r=await api.call('studio.search',{kind,q})
    if(!current())return
    this.submitted=r.items.some(item=>item.section==='members')?q:''
    commit({items:r.items.map((item,i)=>({...item,i,name:names[item.section],time:item.createdAt?stamp(item.createdAt):''})),
      searched:true,value:'',lastKind:kind})
  },
  async orderResults(commit,current,pages,q=this.submitted) {
    const {kind,allowList}=this.data
    const params=orderSearch.lookup(q,allowList,orderSearch.period(this.data))
    if(pages.length>1)params.cursor=pages[pages.length-1]
    const auto=kind==='auto'&&pages.length===1&&maybeOther(q)&&api.can('members.detail')
    const [r,other]=await Promise.all([
      api.call('orders.list',params),
      auto?api.call('studio.search',{kind,q,skipOrders:true}):null
    ])
    if(!current())return
    const records=(other?.items||[]).filter(item=>item.section!=='orders')
    const orders=orderSearch.results(r,params).map(row=>({
      section:'orders',id:row.id,subtitle:row.id,tradeId:row.tradeId,
      title:row.title+' · '+row.statusText,createdAt:row.createdAt
    }))
    const items=records.concat(orders).map((item,i)=>({...item,i,name:names[item.section],
      time:item.createdAt?stamp(item.createdAt):''}))
    this.pages=pages
    this.submitted=q
    const personal=records.some(v=>v.section==='members')||/^o[\w-]{11,63}$/.test(q)
    commit({items,searched:true,value:personal?'':this.data.value,lastKind:kind,cursor:r.cursor||null,pageNo:pages.length})
    scroll()
  },
  next(){
    if(this.data.cursor && this.data.allowList)
      return this.task((commit,current)=>this.orderResults(commit,current,[...this.pages,this.data.cursor]),'loading')
  },
  previous(){
    if(this.pages?.length>1 && this.data.allowList)
      return this.task((commit,current)=>this.orderResults(commit,current,this.pages.slice(0,-1)),'loading')
  },
  open(e) {
    const item=this.data.items[e.currentTarget.dataset.i]
    if(!item || this.data.locked || this.data.loading)return
    const section=item.section
    if(section==='orders')return go('/admin/commerce/index?section=orders',{orderId:item.id,tradeId:item.tradeId||''})
    if(section==='members')return go('/admin/commerce/index?section=members',{q:this.submitted})
    const route=app.searchScopes.some(r=>r[0]===section&&api.can(r[2]))&&app.page(section)
    if(route)return go(route,{q:item.id})
  }
}))

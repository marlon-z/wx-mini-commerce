'use strict'
const {screen,api,go}=require('./studio/page')
const lifetime=require('./commerce/lifetime')
const application=require('./application')
const tools=[
  ['orders','订单查询','订单、付款与退款','orders.list'],
  ['refunds','财务对账','收支明细与报表','finance.report'],
  ['products','商品管理','价格与销售渠道','products.list'],
  ['members','用户与会员','查询会员权益','members.detail'],
  ['rights','权益调整','授权、补偿与撤销','members.adjust']
]
const allowed=entry=>api.can(entry.action)
Page(screen({
  title:'管理工作台',revalidate:true,data:{links:[],extras:[],lifetime:null},
  beforeReveal(){return {links:[],extras:[],lifetime:null}},
  resetPrivate(){this.totals=null;this.registered=[]},
  ready(first,profile){
    const links=tools.map(([id,title,hint,action])=>({id,title,hint,action})).filter(allowed)
    // The server supplies permissions and menu metadata. It cannot supply a
    // page URL, execute code, or replace a built-in entry.
    const extras=(profile.menus||[]).filter(m=>m&&typeof m.id==='string'&&typeof m.action==='string'&&
      m.action.startsWith('ext.'+m.id+'.')&&allowed(m)&&application.extensionPage(m.id))
      .map(({id,title,action})=>({id,title,action}))
    this.registered=extras
    this.setData({links,extras})
  },
  load(commit,refresh){
    return lifetime.load(this,this.identity,{refresh},commit,e=>{throw e})
  },
  open(e){
    if(this.data.locked)return
    const id=e.currentTarget.dataset.id
    const item=tools.find(t=>t[0]===id)
    if(item&&api.can(item[3]))go('/admin/commerce/index?section='+id)
  },
  openExtension(e){
    if(this.data.locked)return
    const id=e.currentTarget.dataset.id
    const item=this.registered?.find(m=>m.id===id)
    const url=item&&allowed(item)&&application.extensionPage(id)
    if(url&&/^\/admin\/extensions\/[a-z][a-z0-9-]{1,35}\/index$/.test(url))wx.navigateTo({url})
  }
}))

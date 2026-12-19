const {screen,api,go,getPref,putPref}=require('./page')
const app=require('../application')
const groups=[...app.more,{title:'管理设置',items:[
  ...app.settings,['version','版本记录','构建与发布状态','studio.version'],
  ['team','人员与权限','岗位、授权与停用','staff.list'],['audit','操作审计','近期变更与结果','audit.list']
]}]
Page(screen({
  title:'更多',permission:app.morePermission,data:{pinHint:app.pinHint||'',groups:[],pinned:false},
  ready() {
    const visible=groups.map(g=>({title:g.title,
      items:g.items.filter(x=>api.can(x[3])).map(([id,label,hint])=>({id,label,hint}))
    })).filter(g=>g.items.length)
    this.setData({reported:!!api.markers().more,groups:visible,pinned:getPref('pin',false)===true})
  },
  pin(e) {
    if (this.data.locked)return
    const pinned=e.detail.value===true
    this.setData({pinned:putPref('pin',pinned)?pinned:!pinned})
  },
  open(e) {
    if(this.data.locked)return
    const id=e.currentTarget.dataset.id
    const entry=groups.flatMap(g=>g.items).find(row=>row[0]===id)
    if(!entry||!api.can(entry[3]))return
    const path=['version','team','audit'].includes(id)?'/admin/studio/'+id:app.page(id)
    if(path)go(path)
  },
  exit() {
    const pages=getCurrentPages()
    let i=pages.length
    while (i>0 && /^admin\//.test(pages[i-1].route)) i--
    if (i>0)wx.navigateBack({delta:pages.length-i,fail:()=>api.back()})
    else wx.reLaunch({url:'/pages/index/index'})
  }
}))

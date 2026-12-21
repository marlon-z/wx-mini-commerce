const cmTheme = require('../theme')
const api = require('../api')
const { isTimelineScene } = require('../../utils/timeline')
const { storageScope } = require('../../utils/cloud-target')
const handoff = require('./handoff')
const DAY = 86400000
const roles = { owner:'负责人', support:'客服', finance:'财务', operator:'运营', viewer:'只读' }
const date = t => Number.isFinite(t) && t>0 ? new Date(t+28800000).toISOString().slice(0,10) : ''
const stamp = t => date(t) ? date(t)+' '+new Date(t+28800000).toISOString().slice(11,16) : '未记录'
const midnight = d => d ? Date.parse(d+'T00:00:00+08:00') : 0
const amount = n => Number.isSafeInteger(n) ? (n / 100).toFixed(2) : '待核实'
const toast = title => wx.showToast({title,icon:'none'})
const confirm = (title,content,confirmText='确认',risk=false) => new Promise(resolve=>wx.showModal({
  title,content,confirmText,confirmColor:risk?cmTheme.danger:cmTheme.primary,
  success:r=>resolve(!!r.confirm), fail:()=>resolve(false)
}))
const preference = key => 'admin_'+key+'_'+storageScope()
function getPref(key, fallback) {
  try {
    const value = wx.getStorageSync(preference(key))
    return value==='' || value==null ? fallback : value
  } catch (_) { return fallback }
}
function putPref(key,value) {
  try { wx.setStorageSync(preference(key),value); return true }
  catch (_) { toast('设置未保存，请检查手机空间'); return false }
}
const scroll = (scrollTop=0) => wx.pageScrollTo && wx.pageScrollTo({scrollTop,duration:0})
const silenceSharing = () => {
  if (wx.hideShareMenu) wx.hideShareMenu({menus:['shareAppMessage','shareTimeline'],fail(){}})
}
const denied = e => /^(DENIED|DISABLED|STALE_SESSION|FORBIDDEN|UNAUTHORIZED|NO_ACCESS|NOT_ADMIN|FORBID|ADMIN_(DENIED|DISABLED|FORBIDDEN|EXPIRED)|ACTOR_CHANGED)$/.test(e?.code)
const revoked = message => Object.assign(Error(message),{code:'STALE_SESSION'})

// Keep secondary routes and drafts in memory only. A hidden page can never
// display a response initiated before the next onShow identity check.
function screen(def) {
  const initial = { cmTheme, title:def.title, locked:true, gateError:'', busy:false, editing:false, loading:false,
    role:'',roleText:'',dev:api.dev,error:'', ...def.data }
  return {
    ...def,
    data:{...initial},
    onLoad(options) {
      this.sequence=0
      this.params=handoff.take(options)
      silenceSharing()
    },
    onShow() {
      this.shown=true
      silenceSharing()
      return this.unlock()
    },
    onHide() {
      this.shown=false
      ++this.sequence
      this.setData({locked:true,gateError:'',busy:false,loading:false})
    },
    onUnload() {
      this.shown=false
      ++this.sequence
      this.params=null
      if (this.resetPrivate) this.resetPrivate()
    },
    discardPrivate(gateError='') {
      this.params={}
      this.identity=''
      if (this.resetPrivate) this.resetPrivate()
      // setData merges keys, so also clear data added after the initial render.
      const reset={}
      for(const key of Object.keys(this.data)) if(!Object.prototype.hasOwnProperty.call(initial,key))reset[key]=null
      this.setData({...reset,...initial,gateError})
    },
    onPullDownRefresh() {
      const done=()=>wx.stopPullDownRefresh()
      if (this.data.editing || this.data.busy || this.data.loading) return done()
      return Promise.resolve(this.data.locked?this.unlock():this.refresh(true)).finally(done)
    },
    async unlock() {
      const seq=++this.sequence
      this.setData({locked:true,gateError:'',busy:false,loading:false})
      if (isTimelineScene()) return this.setData({gateError:'请在小程序内打开管理后台'})
      try {
        const profile=await api.profile()
        if (!this.valid(seq)) return
        if (def.permission && !api.can(def.permission)) throw revoked('没有此页面的使用权限')
        const key=[profile.actorId,profile.role,profile.dev].join('|')
        if (this.identity && this.identity!==key) this.discardPrivate()
        const first=!this.identity
        // Individual records may move to a new handler without a role change.
        // Keep the previous view covered until the server confirms access.
        const update=!first && this.beforeReveal ? await this.beforeReveal(profile,()=>this.valid(seq)) : {}
        if (!this.valid(seq)) return
        this.identity=key
        this.setData({...update,role:profile.role,roleText:roles[profile.role],name:profile.name||'',dev:profile.dev,locked:false,gateError:''})
        if (this.ready) this.ready(first,profile)
        if ((first || def.revalidate) && !this.data.editing) return this.refresh(false)
      } catch (e) {
        if (!this.valid(seq)) return
        if (denied(e)) return this.discardPrivate(e.message || '请重新验证管理权限')
        this.setData({locked:true,gateError:e.message || '暂时无法确认管理权限'})
      }
    },
    valid(seq) { return this.shown && this.sequence===seq },
    async task(operation,kind='busy') {
      if (!this.shown || this.data.locked || this.data.busy || this.data.loading) return
      const seq=++this.sequence
      const current=()=>this.valid(seq)
      const commit=(patch,done)=>{ if (current()) this.setData(patch,done) }
      commit({[kind]:true,error:''})
      try { return await operation(commit,current) }
      catch (e) {
        if (!current()) return
        const message=e.message || '加载失败，请稍后重试'
        if (denied(e)) this.discardPrivate(message)
        else if (kind==='loading') commit({error:message})
        else api.error(e)
      } finally { commit({[kind]:false}) }
    },
    refresh(forced) {
      if (!this.load || this.data.editing) return
      return this.task((commit,current)=>this.load(commit,!!forced,current),'loading')
    },
    async reloadAfterWrite(commit) {
      try { await this.load(commit) }
      catch (e) {
        if (denied(e)) throw e
        commit({error:e.message||'已保存，请刷新'})
      }
    },
    retry() { return this.refresh(true) },
    async onPageBack() {
      if (this.data.busy) return toast('请等待当前操作完成')
      if (!this.data.locked) {
        if ((this.data.editing || this.data.draftPending) && !await confirm('放弃尚未保存的修改？','返回后修改将丢失。','放弃修改',true)) return
        if (this.leaveStep && this.leaveStep()) return
      }
      if (this.shown) api.back()
    }
  }
}
module.exports={screen,api,go:handoff.go,DAY,date,stamp,midnight,amount,toast,confirm,getPref,putPref,scroll,revoked}

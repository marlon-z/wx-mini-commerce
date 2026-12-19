// A timeline viewer (scene 1154) cannot log in, navigate, or use the
// reader's normal local library. The same query may later open in the full app.
function isTimelineScene(options) {
  if (options && options.scene) return Number(options.scene) === 1154
  if (typeof wx === 'undefined') return false
  for (const key of ['getEnterOptionsSync', 'getLaunchOptionsSync']) {
    try {
      const entry = wx[key] && wx[key]()
      if (entry && entry.scene) return Number(entry.scene) === 1154
    } catch (_) { /* Older clients may expose only launch options. */ }
  }
  return false
}

function timelinePage(page) {
  // Set the first render as well as the per-instance state so no account
  // component is attached while the preview is loading.
  page.data.devMode = require('./cloud-target').target().dev
  if (page.data.devMode) {
    page.onDevExternal = function(e) {
      const contact=e.currentTarget.dataset.external==='contact'
      wx.showToast({title:contact?'开发区不发送客服消息':'开发区不向好友发送内容',icon:'none'})
    }
    delete page.onShareAppMessage
    delete page.onShareTimeline
  }
  page.data.timelinePreview = isTimelineScene()
  const load = page.onLoad
  page.onLoad = function (options) {
    if (this.data.devMode && wx.hideShareMenu) wx.hideShareMenu()
    const preview = isTimelineScene()
    if (this.data.timelinePreview !== preview) this.setData({ timelinePreview: preview })
    if (preview) this.previewOptions = options
    else if (load) return load.call(this, options)
  }
  const show = page.onShow
  const ready = page.onReady
  page.onShow = function () {
    if (!this.data.timelinePreview) return show && show.call(this)
    if (isTimelineScene()) return
    // A warm entry into the full app can retain the single-page instance.
    this.setData({ timelinePreview: false }, () => {
      if (this.previewReady && ready) ready.call(this)
    })
    if (load) load.call(this, this.previewOptions)
    this.previewOptions = null
    if (show) return show.call(this)
  }
  if (ready) page.onReady = function () {
    if (this.data.timelinePreview) this.previewReady = true
    else return ready.call(this)
  }
  for (const name of ['onResize', 'onHide', 'onUnload', 'onPullDownRefresh',
    'onShareAppMessage', 'onShareTimeline']) {
    const handler = page[name]
    if (!handler) continue
    page[name] = function (...args) {
      if (!this.data.timelinePreview) return handler.apply(this, args)
      if (name === 'onPullDownRefresh' && wx.stopPullDownRefresh) wx.stopPullDownRefresh()
      if (name === 'onShareAppMessage') return { title: '会员中心', path: '/pages/index/index' }
      if (name === 'onShareTimeline') return { title: '会员中心', query: 'from=timeline' }
    }
  }
  return page
}

module.exports = { isTimelineScene, timelinePage }

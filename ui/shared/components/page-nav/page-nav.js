const { canGoBack } = require('../../utils/navigation')

function measure() {
  let info = {}, rect
  try {
    info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
  } catch (_) {}
  try {
    rect = wx.getMenuButtonBoundingClientRect()
  } catch (_) {}
  const width = info.windowWidth || 375
  const safeTop = Math.max(0, info.statusBarHeight || 0, info.safeArea && info.safeArea.top || 0)
  const valid = rect && rect.height > 0 && rect.height <= 48 && rect.top >= safeTop &&
    rect.top < safeTop + 48 && rect.left > width / 2 && rect.left < width
  const center = valid ? rect.top + rect.height / 2 : safeTop + 22
  const top = Math.max(0, Math.round(center - 22))
  const inset = Math.max(10, (info.safeArea && info.safeArea.left || 0) + 6)
  const side = Math.max(inset + 78, valid ? width - rect.left + 6 : 100)
  return { top, inset, side, height: top + 44 }
}

Component({
  properties: {
    title: String,
    root: Boolean,
    step: Boolean
  },
  data: { top: 20, height: 64, inset: 10, side: 100, previous: false },
  lifetimes: {
    attached() { this.layout() },
    ready() {
      this.syncStack()
      if (!this.data.root && !canGoBack() && wx.hideHomeButton) wx.hideHomeButton({ fail() {} })
    }
  },
  pageLifetimes: {
    show() { this.syncStack() },
    resize() { this.layout() }
  },
  methods: {
    layout() {
      const bounds = measure()
      this.setData(bounds)
      this.triggerEvent('layout', { height: bounds.height })
    },
    syncStack() {
      const previous = canGoBack()
      if (previous !== this.data.previous) this.setData({ previous })
    },
    back() { this.triggerEvent('back') }
  }
})

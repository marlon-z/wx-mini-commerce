const HOME = '/pages/index/index'
const leaving = new WeakSet()

function stack() {
  return typeof getCurrentPages === 'function' ? getCurrentPages() : []
}

function canGoBack() {
  return stack().length > 1
}

// Guard the departing page only. The previous page is immediately usable.
function goBack(fallback = HOME) {
  const pages = stack()
  const current = pages[pages.length - 1]
  if (current && leaving.has(current)) return
  if (current) leaving.add(current)
  const fail = () => {
    if (current) leaving.delete(current)
    // A failed pop must never replace a stack containing unsaved work.
    wx.showToast({ title: '未能返回，请再试一次', icon: 'none' })
  }
  if (pages.length > 1) return wx.navigateBack({ delta: 1, fail })
  return wx.reLaunch({ url: fallback, fail })
}

// The explicit library action differs from returning to the preceding step.
function openLibrary() {
  const pages = stack()
  if (pages.length < 2 || pages[pages.length - 2].route === HOME.slice(1)) return goBack()
  wx.navigateTo({ url: HOME, fail: () => wx.showToast({ title: '请先返回上一页', icon: 'none' }) })
}

module.exports = { canGoBack, goBack, openLibrary }

const cmTheme = require('../../theme')
const api = require('../../api')
const app=require('../../application')
const items = [
  { key: 'home', label: '工作台', url: '/admin/index' },
  { key: 'trade', label: '交易', url: '/admin/commerce/index?section=orders' },
  { key: 'member', label: '会员', url: '/admin/commerce/index?section=members' },
  ...app.nav,
  { key: 'more', label: '更多', url: '/admin/studio/more' }
]

function visible() {
  const targets = {
    trade: api.can('orders.list') ? 'orders' : api.can('products.list') ? 'products' : '',
    member: api.can('members.detail') ? 'members' : app.memberFallback(api.can),
    ...app.navTargets(api.can)
  }
  return items.filter(item => targets[item.key] !== '').map(item =>
    targets[item.key] ? { ...item, url:item.url.split('=')[0]+'='+targets[item.key] } : item)
}

Component({
  properties: { active: String, markers: Object },
  data: { items, dev:api.dev },
  lifetimes: { attached() { this.setData({items:visible(),indicators:api.markers()}) } },
  pageLifetimes: { show() { this.setData({items:visible(),indicators:api.markers()}) } },
  methods: {
    switchTab(event) {
      const target = visible().find(item => item.key === event.currentTarget.dataset.key)
      const pages = getCurrentPages()
      const page = pages[pages.length - 1]
      if (!page || !target || this.locked || !/^admin\//.test(page.route)) return
      const path = target.url.slice(1).split('?')[0]
      let start = pages.length - 1
      while (start > 0 && /^admin\//.test(pages[start - 1].route)) start--
      const depth = pages.length - 1 - start
      if (!depth && this.data.active === target.key && page.route === path && !page.data.detail) return
      const area = pages.slice(start)
      if (area.some(p=>p.data.busy || p.data.submitting)) {
        wx.showToast({ title: '请等待当前操作完成', icon: 'none' })
        return
      }
      this.locked = true
      const done = () => { this.locked = false }
      const fail = () => {
        done()
        wx.showToast({ title: '未能切换栏目，请重试', icon: 'none' })
      }
      // Collapse drill-down pages before changing tabs. Replacing just the leaf
      // would retain one more dashboard for every summary → detail → home loop.
      const replace = () => wx.redirectTo({ url: target.url, fail, complete: done })
      const go = () => {
        if (!depth) return replace()
        const root = pages[start]
        wx.navigateBack({
          delta: depth, fail,
          success() {
            if (root.route === path && !root.data.editing && !root.data.detail &&
              (!target.url.includes('?section=') || root.data.section === target.url.split('=')[1])) return done()
            // Do not redirect if the user has already navigated out of the admin stack.
            if (getCurrentPages().slice(-1)[0] !== root) return done()
            replace()
          }
        })
      }
      if (!area.some(p=>p.data.editing)) return go()
      wx.showModal({
        title: '放弃尚未保存的修改？', content: '切换栏目后修改将丢失。',
        confirmText: '放弃修改', confirmColor: cmTheme.danger,
        success: res => res.confirm ? go() : done(), fail: done
      })
    }
  }
})

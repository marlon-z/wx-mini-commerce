'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {collect, materialize} = require('../tools/client-files')

function history(t, responses) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-count-'))
  let page
  t.after(() => {
    if (page) page.onUnload()
    delete global.wx
    delete global.Page
    fs.rmSync(dir, {recursive:true, force:true})
  })
  materialize(dir, collect({standalone:true}))
  const membership = require(path.join(dir, 'utils/membership'))
  const query = t.mock.method(membership, 'call', async () => responses.shift())
  global.wx = { getStorageSync(){}, removeStorageSync(){}, setStorageSync(){}, pageScrollTo(){} }
  global.Page = spec => {
    page = { ...spec, setData(values, done) { Object.assign(this.data, values); if (done) done() } }
  }
  require(path.join(dir, 'pages/orders/index'))
  page.onLoad()
  const filter = tab => page.onFilter({currentTarget:{dataset:{tab}}})
  return {page, filter, query}
}

const paid = [1,2,3].map(i => ({
  orderId:'M20261220-123456-ORDER'+i, state:'delivered', status:'success',
  price:300, days:1, createdAt:1000+i
}))

test('changing order tabs counts the visible rows without a network reload', async t => {
  const {page, filter, query} = history(t, [{orders:paid}])
  await page.onShow()
  assert.equal(page.data.countText, '共 3 笔订单')
  filter(1)
  assert.equal(page.data.rows.length, 0)
  assert.equal(page.data.countText, '共 0 笔订单')
  filter(2)
  assert.equal(page.data.countText, '共 3 笔订单')
  assert.equal(query.mock.callCount(), 1)
})

test('paged history distinguishes partial matches and totals and allows loading past zero matches', async t => {
  const unpaid = {...paid[0], status:'unpaid', state:'pending'}
  const {page, filter, query} = history(t, [
    {orders:paid.slice(1), cursor:paid[1].orderId},
    {orders:[unpaid]}
  ])
  await page.onShow()
  assert.equal(page.data.countText, '已加载 2 笔订单')
  filter(2)
  assert.equal(page.data.countText, '已加载订单中匹配 2 笔')
  filter(1)
  assert.equal(page.data.more, true)
  assert.equal(page.data.countText, '已加载订单中匹配 0 笔')
  await page.onLoadMore()
  assert.equal(page.data.more, false)
  assert.equal(page.data.countText, '共 1 笔订单')
  assert.deepEqual(page.data.rows.map(row => row.orderId), [unpaid.orderId])
  filter(2)
  assert.equal(page.data.countText, '共 2 笔订单')
  filter(0)
  assert.equal(page.data.countText, '共 3 笔订单')
  assert.equal(query.mock.callCount(), 2)
})

test('empty all-orders copy is product neutral and separate from an incomplete page', () => {
  const template = fs.readFileSync(path.join(__dirname, '../ui/shared/pages/orders/index.wxml'), 'utf8')
  assert.ok(template.includes('<view wx:else>暂无订单</view>'))
  assert.ok(template.includes('已加载的订单中暂无匹配结果'))
  assert.ok(template.includes('bindtap="onLoadMore"'))
})

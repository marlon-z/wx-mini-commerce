'use strict'

// Offline example only. The simulated provider below has no access to a live
// database, network, login session or credentials. Never expose it as an API.
const { createAttempts, createCatalog, createCheckout, createCenter, createOrderRequests } = require('../../modules/order/index')
const { createLedger, createPayment } = require('../../modules/payment/index')
const { createProvider } = require('./provider')
const { createStore } = require('./memory')

const books = [
  { id: 'atlas', productId: 'book_atlas', price: 680 },
  { id: 'scores', productId: 'book_scores', price: 250 }
]

// This application sells individual ebooks. The immutable product binding
// comes from the order. Later catalog price changes cannot alter a paid sale.
function makeGrant(bindings) {
  const items = new Map()
  for (const { id, productId } of bindings) {
    if (!id || !productId || (items.has(productId) && items.get(productId) !== id)) {
      throw Error('INVALID_ITEM_BINDING')
    }
    items.set(productId, id)
  }
  return ({row}) => row.cardId && items.get(row.productId) === row.cardId ? {item:row.cardId} : null
}

const buyout = Object.freeze({
  canPurchase({ row, rights }) {
    return !rights?.shelf?.includes(row.cardId)
  },
  // Keep historical bindings even after products leave the sellable catalog.
  grant: makeGrant(books),
  accessForOrder({ order, rights }) {
    return { permanent: Array.isArray(rights?.shelf) && rights.shelf.includes(order.cardId) }
  },
  recalculate(grants) {
    return { shelf: [...new Set(grants.map(grant => grant.item))].sort() }
  },
  activeDays: () => 0,
  entitlement: record => ({ shelf: record?.shelf?.slice() || [] })
})

function createBookshop(benefits = buyout) {
  const user = { appid: 'bookshop', openid: 'reader', env: 0 }
  const store = createStore(books, benefits.entitlement)
  const { db, doc, key } = store
  const catalog = createCatalog({ store, cards: books })
  const checkout = createCheckout({ store, catalog })
  const attempts = createAttempts({ store, catalog, checkout, canPurchase: benefits.canPurchase })
  const ledger = createLedger({ store, attempts, checkout, benefits })
  const center = createCenter({ store, attempts, checkout, capabilities: () => ({ orderCenterV2: true }) })
  const provider = createProvider(user, attempts.validTradeId)
  const payment = createPayment({ store, checkout, attempts, ledger, center, catalog,
    channel: provider.channel, configuration: provider.configuration, canSell: () => true, iosEnabled: () => false })
  const orders = createOrderRequests({ ...store, payment, center, attempts, ledger, checkout, iosEnabled: () => false })
  const rights = () => doc(db, 'rights', key(user.openid)).read()
  const order = ref => doc(db, 'orders', ref.orderId).read()
  let sequence = 0

  async function place(item) {
    const product = books.find(book => book.id === item)
    if (!product) throw Error('UNKNOWN_ITEM')
    const ref = await orders.handle({ action: 'createOrder', cardId: item, platform: 'android',
      intentId: 'book-transaction-' + (++sequence), expectedEnv: 0, expectedPrice: product.price,
      productVersion: 0, orderProtocol: 2, numberedTrades: true, code: 'offline-login'
    }, { OPENID: user.openid, APPID: user.appid })
    if (ref.error) throw Error(ref.error)
    return provider.accept(ref)
  }

  return {
    place, order, activity: provider.activity,
    deliver: async ref => payment.syncDeliveryEvent(provider.delivery(ref)),
    refund: async (ref, cumulativeAmount) => payment.syncRefundEvent(user.openid, provider.refund(ref, cumulativeAmount)),
    grants: () => rights()?.grants || [],
    shelf: () => benefits.entitlement(rights()).shelf
  }
}

async function run() {
  const shop = createBookshop()
  const atlas = await shop.place('atlas')
  const scores = await shop.place('scores')
  await shop.deliver(atlas)
  await shop.deliver(scores)
  await shop.deliver(atlas)
  console.log('两本书发放后', shop.shelf())
  await shop.refund(atlas, 200)
  console.log('第一本部分退款后', shop.shelf())
  await shop.refund(atlas, atlas.amount)
  console.log('第一本全额退款后', shop.shelf())
}

if (require.main === module) run().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
module.exports = { createBookshop, buyout, makeGrant }

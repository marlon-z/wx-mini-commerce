'use strict'
// The trusted host supplies product definitions. Never accept prices,
// durations or channel availability from the initiating client.
module.exports = function createCatalog({ store, cards, decorate = () => ({}),
  policy: giftPolicy = () => ({}), unavailable = '此商品暂未开放购买' }) {
  const { db, names } = store
  function current(source, now) {
    if (!source) return {}
    return source.effectiveAt > now ? source.previous || {} : source
  }
  const validPrice = n => Number.isSafeInteger(n) && n > 0 && n <= 1000000
  const isVersion = n => Number.isSafeInteger(n) && n > 0
  function product(card, source, enabled, gifts, platform, now = Date.now()) {
    const row = current(source, now)
    const versioned = isVersion(row.version)
    const verified = versioned
      ? row.verified === true && row.id === card.id && row.days === card.days &&
        validPrice(row.price) && typeof row.wxEnabled === 'boolean' && typeof row.iosEnabled === 'boolean'
      : (!row.version && validPrice(row.price) && row.price === card.price && (row.days == null || card.days === row.days))
    const price = verified ? row.price : card.price
    const originalPriceVerified = !versioned && verified && row.originalPriceVerified === true &&
      Number.isSafeInteger(row.originalPrice) && row.originalPrice > price
    const wxEnabled = row.wxEnabled !== false
    const iosEnabled = row.iosEnabled !== false
    const channel = !platform ? wxEnabled || iosEnabled : platform === 'ios' ? iosEnabled : wxEnabled
    const window = (!row.startsAt || Number.isSafeInteger(row.startsAt) && row.startsAt <= now) &&
      (!row.endsAt || Number.isSafeInteger(row.endsAt) && row.endsAt > now)
    const productVersion = versioned ? row.version : 0
    return {
      ...decorate(card, gifts), ...card, price, version: productVersion, productVersion, wxEnabled, iosEnabled,
      title: versioned && typeof row.title === 'string' && row.title ? row.title : card.title,
      description: versioned && typeof row.description === 'string' ? row.description : '',
      rank: versioned && Number.isInteger(row.rank) ? row.rank : cards.indexOf(card) + 1,
      recommended: versioned && row.recommended === true,
      originalPriceVerified, originalPrice: originalPriceVerified ? row.originalPrice : 0,
      productId: row.productId,
      enabled: Boolean(enabled && channel && window && verified && row.enabled === true &&
        (card.productId === undefined || card.productId === row.productId) &&
        typeof row.productId === 'string' && row.productId && row.productId.trim() === row.productId)
    }
  }

  // Default off in live calls unless the payment adapter has checked its own
  // credentials. Development calls may list isolated simulated catalog entries.
  async function products(appid, openid, platform, enabled = true) {
    if (!cards.length) return []
    const gifts = giftPolicy(openid)
    const { data } = await db.collection(names.products).where({ _id: db.command.in(cards.map(card => card.id)) }).get()
    const rows = new Map(data.map(row => [row._id, row]))
    const now = Date.now()
    return cards.map(card => product(card, rows.get(card.id), enabled, gifts, platform, now))
      .sort((a,b) => a.rank - b.rank)
  }

  function verifyQuote(card, options = {}) {
    if (!card || !card.enabled) return { error: 'PAYMENT_UNAVAILABLE', message: unavailable }
    const { expectedPrice, productVersion, platform } = options
    const baseline = cards.find(item => item.id === card.id)
    if (!baseline || (platform === 'ios' ? !card.iosEnabled : !card.wxEnabled)) {
      return { error: 'PAYMENT_UNAVAILABLE', message: '当前渠道暂不支持购买' }
    }
    // Older clients can continue with unchanged prices. It never signs a new price
    // that the older client did not show or confirm.
    const noQuote = expectedPrice === undefined && productVersion === undefined
    if (noQuote ? card.price !== baseline.price :
      expectedPrice !== card.price || productVersion !== card.productVersion) {
      return { error: 'PRICE_CHANGED', message: '商品已更新，请刷新后重新确认' }
    }
    return null
  }

  function matches(source, order, now = Date.now()) {
    const base = cards.find(item => item.id === order.cardId)
    if (!base || !source) return false
    const v = product(base, source, true, { enabled: false }, order.platform, now)
    return v.enabled && v.price === order.price && v.days === order.days && v.productId === order.productId &&
      v.productVersion === (order.productVersion || 0) && (order.platform === 'ios' ? v.iosEnabled : v.wxEnabled)
  }

  return { cards, policy: giftPolicy, products, product, verifyQuote, matches }
}

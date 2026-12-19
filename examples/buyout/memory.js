'use strict'
const { createHash } = require('node:crypto')

// Minimal store adapter for the offline example. Serial transactions publish
// a snapshot only on successful return, so a failed write cannot leak grants.
function createStore(products, entitlement) {
  const db = { rows: new Map(products.map(book => ['products/' + book.id, { ...book, enabled: true }])) }
  let queue = Promise.resolve()
  db.runTransaction = fn => {
    const result = queue.then(async () => {
      const tx = { rows: structuredClone(db.rows) }
      const value = await fn(tx)
      db.rows = tx.rows
      return value
    })
    queue = result.catch(() => {})
    return result
  }
  function doc(source, name, id) {
    if (!['products', 'orders', 'transactions', 'rights'].includes(name)) throw Error('UNEXPECTED_COLLECTION')
    const ref = name + '/' + id
    const rows = source.rows
    return {
      read: () => rows.has(ref) ? { _id: id, ...structuredClone(rows.get(ref)) } : null,
      async set({ data }) { rows.set(ref, structuredClone(data)) },
      async update({ data }) {
        if (!rows.has(ref)) throw Error('DOCUMENT_MISSING')
        rows.set(ref, { ...rows.get(ref), ...structuredClone(data) })
      }
    }
  }
  const key = (...parts) => createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 32)
  return { db, doc, key, read: async ref => ref.read(), entitlement }
}

module.exports = { createStore }

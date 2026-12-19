'use strict'
const { createHash } = require('node:crypto')

// The host initializes the SDK and supplies a fixed logical collection map.
// A transaction passes its own source. Never take a collection name from a client.
function createStore(db, collections) {
  const names = Object.freeze({ ...collections })
  const key = (...parts) => createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 32)

  function doc(source, collection, id) {
    if (!Object.hasOwn(names, collection) || typeof id !== 'string' || !id || id.includes('/')) {
      throw Error('Invalid document')
    }
    return source.collection(names[collection]).doc(id)
  }

  async function read(ref) {
    try {
      return (await ref.get()).data || null
    } catch (error) {
      if (/document (?:with .* )?does not exist|document not found/i.test(error.message || error.errMsg || String(error))) return null
      throw error
    }
  }
  return { db, doc, read, key, names }
}

module.exports = { createStore }

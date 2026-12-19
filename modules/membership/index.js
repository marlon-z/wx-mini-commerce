'use strict'
const { entitlement, priorEntitlement, recalculate, grantStart, byStart } = require('../../core/entitlements')

// Grant only the duration the buyer confirmed. The current catalog might
// already contain a newer offer by the time the platform confirms delivery.
const membership = Object.freeze({
  entitlement,
  recalculate,
  grant({ row, rights }) {
    const { days } = row
    if (rights?.permanent || !Number.isSafeInteger(days) || days < 0 ||
        !Number.isSafeInteger(days * 86400000)) return null
    return { days }
  },
  activeDays(row, count) {
    return row.days * count
  }
})

module.exports = { membership, entitlement, priorEntitlement, recalculate, grantStart, byStart }

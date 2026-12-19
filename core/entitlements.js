'use strict'

function entitlement(record, now = Date.now()) {
  const permanent = Boolean(record && record.permanent)
  const expiresAt = record && record.expiresAt || 0
  return { active: permanent || expiresAt > now, permanent, expiresAt }
}

// Records predating the grant list only contain the aggregate expiration.
// Preserve that starting point when rebuilding rights after a purchase, gift or refund.
function priorEntitlement(record) {
  if (!record) return null
  if (Array.isArray(record.grants)) return record.priorEntitlement || null
  if (!record.permanent && !record.expiresAt) return null
  return { permanent: !!record.permanent, expiresAt: record.expiresAt || 0 }
}

// Preserve the platform payment timestamp for accounting. Compensation for
// delayed fulfilment belongs to this grant only, including after refunds.
const grantStart = grant => grant.startsAt || grant.paidAt
const byStart = (a, b) => grantStart(a) - grantStart(b) || String(a.orderId).localeCompare(String(b.orderId))

function recalculate(grants, record) {
  const prior = priorEntitlement(record)
  const sorted = grants.slice().sort(byStart)
  let expiresAt = prior && prior.expiresAt || 0
  let permanent = !!(prior && prior.permanent)
  for (const grant of sorted) {
    if (grant.days === 0) permanent = true
    else expiresAt = Math.max(expiresAt, grantStart(grant)) + grant.days * 86400000
  }
  return prior ? { permanent, expiresAt, priorEntitlement: prior } : { permanent, expiresAt }
}

module.exports={entitlement,priorEntitlement,recalculate,grantStart,byStart}

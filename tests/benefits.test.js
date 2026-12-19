'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')

const { membership } = require('../modules/membership/index')
const { decideDelivery } = require('../modules/payment/payment-delivery')
const now = 1800000000000
const day = 86400000

test('time grants use the original order duration and begin no earlier than delivery', () => {
  const previous = { expiresAt: now + day, permanent: false }
  const initial = { id: 'first', entry: { tradeId: 'a', paidAt: now - 10000 },
    row: { days: 13 }, rights: previous, now, delivery: true }
  const result = decideDelivery(initial, membership)
  const aggregate = membership.recalculate(result.grants, previous)
  assert.equal(result.grants[0].startsAt, now)
  assert.equal(aggregate.expiresAt, now + 14 * day)
  assert.deepEqual(aggregate.priorEntitlement, previous)
  assert.equal(membership.activeDays(initial.row, 2), 26)
  assert.equal(membership.entitlement(aggregate, now + 14 * day).active, false)
  assert.deepEqual(membership.recalculate([], { grants: result.grants, ...aggregate }),
    { ...previous, priorEntitlement: previous })
})

test('permanent grants keep the old time balance, and reversal restores the remaining grants', () => {
  const gifted = { orderId: 'trial', source: 'gift', paidAt: now, days: 7 }
  const first = { id: 'permanent', entry: { tradeId: 'b', paidAt: now + 1 },
    row: { days: 0 }, rights: { grants: [gifted] }, now: now + 1, delivery: true }
  const granted = decideDelivery(first, membership)
  const rights = { grants: granted.grants, ...membership.recalculate(granted.grants, first.rights) }
  assert.equal(membership.entitlement(rights, now + 15 * day).active, true)
  assert.equal(rights.permanent, true)
  assert.equal(membership.grant({ row: { days: 1 }, rights }), null)
  const revoked = decideDelivery({ ...first, rights, entry: { ...first.entry, refunded: true } }, membership)
  assert.deepEqual(revoked.grants, [gifted])
  assert.deepEqual(membership.recalculate(revoked.grants, rights), { permanent: false, expiresAt: now + 7 * day })
})

test('invalid stored duration never turns into an implicit lifetime membership', () => {
  for (const days of [undefined, null, false, '0', -2, 0.5, Number.MAX_SAFE_INTEGER]) {
    const input = { id: 'first', entry: { tradeId: 'a', paidAt: now }, now, row: { days } }
    assert.equal(decideDelivery(input, membership).conflict, true)
  }
})

test('the verified trade owns identity and time fields, even under a custom strategy', () => {
  const input = { id: 'first', entry: { tradeId: 'a', paidAt: now - 1 }, now, row: {} }
  const strategy = { grant: () => ({ item: 'brass', orderId: 'other', tradeId: 'wrong', paidAt: 1, startsAt: 1 }) }
  assert.deepEqual(decideDelivery(input, strategy).grants, [
    { item: 'brass', tradeId: 'a', orderId: 'first', paidAt: now - 1, startsAt: now }
  ])
})

'use strict'

const { createTradeCore, requireRole } = require('./admin-core')
const createOrders = require('./admin-orders')
const createTimeReviews = require('./admin-time-reviews')
const createReports = require('./admin-reports')
const rollup = require('./admin-rollup')
const { createAdminGateway } = require('./admin-gateway')
const { createAccess } = require('./admin-access')
const { permissionsFor } = require('./admin-permissions')
const { assessUpdate, compareVersions, validateRelease } = require('./update-policy')

const owner=['owner'],finance=['owner','finance'],trade=[...finance,'support']

function route(roles,run,write=false) {
  return {roles, write, run(ctx,p={}) {
    requireRole(ctx,...roles)
    return run(ctx,p)
  }}
}

// Compiled once per application; the caller identity lives in ctx exclusively.
// A product may omit the entire staff, finance or review surface.
function createTradeAdmin({cards, fallbackTitle='商品', labels={}, financeEnabled=true, reviewEnabled=true, timeReviews=false, accessForOrder}) {
  if (!cards || typeof cards!=='object' || Array.isArray(cards) ||
      !Object.values(cards).every(card=>typeof card?.title==='string' && card.title.trim())) {
    throw Error('Invalid catalog')
  }
  const core = createTradeCore({cards, fallbackTitle})
  const reviews = financeEnabled && timeReviews===true ? createTimeReviews(core) : null
  const orders = createOrders(core,{
    replaced:'换购其他商品',start:'权益起算',partial:'',...labels
  },accessForOrder,reviews)
  const reports = createReports(core,reviews)
  const actions = {
    'orders.list': route(trade,orders.list),
    'orders.detail': route(trade,orders.details),
    'orders.copy': route(trade,orders.authorizeCopy)
  }
  if (reviewEnabled) actions['orders.check'] = route(owner,orders.act,true)
  if (financeEnabled && reviewEnabled) actions['orders.submitRefund']=route(owner,orders.act,true)
  if (financeEnabled) Object.assign(actions,{
    'orders.refund':route(owner,orders.act,true),
    'orders.release':route(owner,orders.act,true),
    'finance.report':route(finance,reports.report),
    'finance.rollup':route(finance,reports.build,true),
    'finance.cases':route(finance,reports.reservations),
    'finance.export':route(finance,reports.report),
    'finance.compare':route(finance,reports.bill),
    'finance.import':route(finance,reports.bill,true),
  })
  if(reviews) Object.assign(actions,{
    'finance.resolve':route(owner,reviews.resolve,true),
    'finance.lifetime':route([...finance,'viewer'],reports.lifetime),
    'finance.lifetimeRollup':route(finance,reports.buildLifetime,true)
  })
  return { actions, orders, reports, rollup, core, reviews }
}

// Frontend permission lists and runtime authorization use this exact same registry.
function managementActions({trade,members,catalog}) {
  const owner=['owner'],support=['owner','support'],operator=['owner','operator']
  const actions={
    ...trade.actions,
    'products.list':route([...operator,'finance'],catalog.products),
    'products.save':route(operator,catalog.productChange,true),
    'products.publish':route(owner,catalog.productChange,true),
  }
  if(members)Object.assign(actions,{
    'members.list':route(owner,members.list),
    'members.rollup':route(owner,members.build,true),
    'members.detail':route(support,members.detail),
    'members.upgrades':route(owner,members.upgrades),
    'members.preview':route(owner,members.adjust),
    'members.adjust':route(owner,members.adjust,true),
  })
  return actions
}

module.exports = {
  updateActions:require('./commerce-update').updateActions,
  ...require('./admin-workspace'),
  managementActions,
  createMemberAdmin:require('./admin-members').createMemberAdmin,
  ruleAt:require('./admin-members').ruleAt,
  createProductAdmin:require('./admin-products'),
  createTradeAdmin, createAdminGateway, createAccess, permissionsFor, route,
  assessUpdate, compareVersions, validateRelease
}

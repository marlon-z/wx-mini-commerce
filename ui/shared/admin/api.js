const target = require('../utils/cloud-target').target()
const dev = target.dev
const pending = new Map()
const transfers = new Map()
let active
let indicators={}
let usage
// CloudBase warm instances can hold samples taken at different times.
// Reuse the newest authorized sample across the dashboard and its detail.
function recentUsage() {
  if(!usage || !can('ops.health'))return null
  const elapsed=Date.now()-usage.received
  const {asOf,resources}=usage.data
  const day=value=>Math.floor((value+28800000)/86400000)
  if(elapsed<0 || asOf+elapsed-resources.fetchedAt>=900000 ||
      day(asOf+elapsed)!==day(resources.fetchedAt))return null
  return {asOf:asOf+elapsed,resources}
}
function markers(){
  if(!active || indicators.actor!==active.actorId || indicators.role!==active.role || Date.now()>indicators.until)return {}
  return indicators.value
}
let revision = 0
const requestId = () => 'A' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
const can = action => !!active && active.permissions.indexOf(action) >= 0
const reset = () => { active = null; indicators={}; usage=null; revision++; pending.clear(); transfers.clear() }

function handoff(value) {
  const token = requestId()
  const now = Date.now()
  for (const [id, x] of transfers) if (x.until < now) transfers.delete(id)
  if (transfers.size >= 6) transfers.clear()
  transfers.set(token, { until: now + 45000, value })
  return token
}
function take(token) {
  const entry = transfers.get(token)
  transfers.delete(token)
  return entry && Date.now() < entry.until ? entry.value : undefined
}

async function send(action, payload, id) {
  if (!target.invoke && (!target.env || !target.admin || !wx.cloud)) throw Error('请重新打开小程序')
  const rev = revision
  const stale = () => Object.assign(Error('账号已变化，请重新打开管理后台'), { code: 'STALE_SESSION' })
  let reply
  try {
    const data={ action, payload, requestId: id, ...(active && action !== 'profile' ? { account: active.actorId } : {}) }
    reply = target.invoke ? await target.invoke('admin',data) :
      (await wx.cloud.callFunction({name:target.admin,config:{env:target.env},data})).result
  } catch (_) {
    throw Object.assign(Error('网络中断，请重试以核对结果'), { code: 'UNKNOWN_RESULT' })
  }
  if (rev !== revision) throw stale()
  if (!reply || !reply.ok) {
    if(reply?.code==='FORBIDDEN')usage=null
    if (!reply || ['DENIED','DISABLED','STALE_SESSION'].includes(reply.code)) reset()
    throw Object.assign(Error(reply && reply.message || '管理服务连接失败'), {
      code: reply && reply.code || 'UNKNOWN_RESULT', details: reply && reply.details
    })
  }
  const info = reply.profile
  if (!info || info.dev !== dev || !info.actorId || !Array.isArray(info.permissions)) {
    reset()
    throw stale()
  }
  if (active && active.actorId !== info.actorId) {
    reset()
    if (action !== 'profile') throw stale()
  }
  if(active?.role!==info.role || !info.permissions.includes('ops.health'))usage=null
  active = info
  if(action==='ops.health' && can(action)) {
    const {asOf,resources}=reply.data||{}
    const newer=recentUsage()
    if(newer && (!resources || newer.resources.fetchedAt>resources.fetchedAt))return newer
    if(Number.isFinite(asOf)&&Number.isFinite(resources?.fetchedAt)&&resources.fetchedAt<=asOf)
      usage={received:Date.now(),data:{asOf,resources}}
  }
  if(action==='studio.overview' && reply.data) {
    const {pending=[]}=reply.data
    indicators={actor:info.actorId,role:info.role,until:Date.now()+300000,value:{
      trade:can('orders.list')&&pending.some(r=>r.count>0),
      ...require('./application').markers(reply.data,can)
    }}
  }
  return action === 'profile' ? info : reply.data
}
const call = (action, payload = {}) => send(action, payload, requestId())
const profile = () => call('profile')
function write(action, payload = {}, token) {
  if (!can(action)) return Promise.reject(Error('请重新进入后台核对权限'))
  const key = JSON.stringify([active.actorId, action, payload, token])
  const prior = pending.get(key)
  if (prior && prior.promise) return prior.promise
  const id = token || (prior && prior.id) || requestId()
  const entry = { id }
  pending.set(key, entry)
  entry.promise = send(action, payload, id).then(result => {
    pending.delete(key)
    return result
  }, e => {
    entry.promise = null
    if (!['UNKNOWN_RESULT','BUSY','UNAVAILABLE'].includes(e.code)) pending.delete(key)
    else setTimeout(() => { if (pending.get(key) === entry) pending.delete(key) }, 300000)
    throw e
  })
  return entry.promise
}
function copy(data) {
  return new Promise((resolve, reject) => wx.setClipboardData({ data: String(data), success: resolve,
    fail: () => reject(Error('复制失败，请重试')) }))
}
function error(e) {
  wx.showToast({ title: (e && e.message) || '操作未完成，请稍后再试', icon: 'none' })
}
function back() {
  if (getCurrentPages().length > 1) wx.navigateBack()
  else wx.reLaunch({ url: require('../utils/commerce-options').memberPath||'/pages/member/member' })
}
module.exports = { markers, recentUsage, profile, call, write, requestId, can, handoff, take, copy, error, back, dev }

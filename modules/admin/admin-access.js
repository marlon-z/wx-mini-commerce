'use strict'

const { deploymentEvidence: readEvidence } = require('./deployment-evidence')

// These actions run behind the common gate, which resolves an actor from
// trusted CloudBase context on every request. No identity from a form is a caller.
const ROLES = ['support', 'operator', 'finance', 'viewer']
const labels = { owner: '负责人', support: '客服', operator: '运营', finance: '财务', viewer: '只读' }
const DAY = 86400000
const validId = v => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
const inScope = (ctx, r) => !!r && r.appid === ctx.appid && r.scope === ctx.scope
const short = id => validId(id) ? id.slice(0, 8).toUpperCase() : '未记录'
const clean = (v, max = 120) => typeof v === 'string' ? v.slice(0, max)
  .replace(/[\x00-\x1f\x7f]/g, ' ').replace(/https?:\/\/[^\s]+/gi, '（链接已隐藏）')
  .replace(/[a-zA-Z0-9_-]{24,}|1[3-9][0-9]{9}/g, '（已隐藏）').trim() : ''

function plain(ctx, value, max, msg, min = 1) {
  const s = typeof value === 'string' ? value.trim() : ''
  if (s.length < min || s.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)) ctx.fail('INVALID_INPUT', msg)
  return clean(s, max)
}
function guard(ctx, ...roles) {
  if (ctx.role !== 'owner' && !roles.includes(ctx.role)) ctx.fail('FORBIDDEN', '没有此项权限')
}
const isStaff = (ctx, row) => inScope(ctx, row) && ROLES.includes(row.role) && validId(row._id) &&
  row._id !== ctx.ownerId
const isActive = (ctx, row) => isStaff(ctx, row) && row.enabled === true &&
  (row.expiresAt === 0 || Number.isSafeInteger(row.expiresAt) && row.expiresAt > ctx.now)
const roleName = role => Object.prototype.hasOwnProperty.call(labels, role) ? labels[role] : '未记录'

async function page(ctx, coll, where, cursor, field = 'updatedAt', fields) {
  const size = 20
  let filter = where
  if (cursor) {
    if (!Number.isSafeInteger(cursor.at) || cursor.at <= 0 || typeof cursor.id !== 'string' ||
        !/^[\w-]{1,80}$/.test(cursor.id)) ctx.fail('BAD_CURSOR', '列表已变化，请刷新')
    const q = ctx.db.command
    filter = q.and([where, q.or([
      { [field]: q.lt(cursor.at) },
      { [field]: cursor.at, _id: q.lt(cursor.id) }
    ])])
  }
  let query = ctx.collection(coll).where(filter).orderBy(field, 'desc').orderBy('_id', 'desc')
  if (fields) query = query.field(fields)
  const { data } = await query.limit(size + 1).get()
  const items = data.slice(0, size)
  const last = items[items.length - 1]
  return { items, cursor: data.length > size ? { id: last._id, at: last[field] } : null }
}

function present(ctx, r) {
  return {
    id: r._id, ref: short(r._id), name: clean(r.name, 24), role: r.role, roleText: roleName(r.role),
    exportAllowed: r.role === 'finance' && r.enabled === true && r.exportAllowed === true,
    version: r.version, expiresAt: r.expiresAt || 0, updatedAt: r.updatedAt, enabled: !!r.enabled,
    state: !r.enabled ? '已停用' : !isActive(ctx,r) ? '已到期' : ctx.dev ? '仅演练' : '已授权'
  }
}
async function staffList(ctx, p) {
  guard(ctx)
  const data = await page(ctx, 'staff', { appid: ctx.appid, scope: ctx.scope }, p.cursor)
  return { ...data, items: data.items.filter(r => isStaff(ctx, r)).map(r => present(ctx, r)),
    principal: short(ctx.ownerId), dev: ctx.dev }
}
function staffTarget(ctx, p) {
  const byUser = typeof p.openid === 'string' && /^[\w-]{12,64}$/.test(p.openid)
  if ((!byUser && !validId(p.id)) || (byUser && p.id) || (!byUser && p.openid)) {
    ctx.fail('INVALID_MEMBER', '请填写完整的用户 ID')
  }
  const id = byUser ? ctx.key(p.openid) : p.id
  if (!validId(ctx.ownerId) || ctx.ownerId === id || ctx.actorId === id) {
    ctx.fail('PROTECTED', '不能变更负责人或自己的权限')
  }
  return { id, byUser }
}
async function changeSet(ctx, p, tx) {
  const { id, byUser } = staffTarget(ctx, p)
  const row = await ctx.read('staff', id, tx)
  if ((row && !isStaff(ctx, row)) || (!row && !byUser)) ctx.fail('NO_STAFF', '此人员记录不可用')
  if (typeof p.enabled !== 'boolean') ctx.fail('INVALID_ROLE', '请选择授权状态')
  const stop = !p.enabled
  if (stop && !row?.enabled) ctx.fail('STAFF_INACTIVE', '当前无需停用')
  if (!row || (!stop && !isActive(ctx,row))) {
    const seen = await ctx.read('identities', id, tx)
    if (!seen || seen.appid !== ctx.appid || (seen.scope && seen.scope !== ctx.scope) ||
        !Number.isSafeInteger(seen.verifiedAt) || seen.verifiedAt > ctx.now ||
        !Number.isSafeInteger(seen.expiresAt) || seen.expiresAt <= ctx.now) {
      ctx.fail('UNVERIFIED', '请对方近期在本小程序查看用户 ID 后再核实身份')
    }
  }
  const reason = plain(ctx, p.reason, 120, '请填写 2 至 120 字的操作原因', 2)
  const role = stop ? row.role : p.role
  if (!ROLES.includes(role)) ctx.fail('INVALID_ROLE', '该角色不可授予')
  if (p.exportAllowed !== undefined && (typeof p.exportAllowed !== 'boolean' ||
      p.exportAllowed && (role !== 'finance' || stop))) ctx.fail('INVALID_EXPORT','仅在岗财务可单独授权导出')
  const exportAllowed = !stop && role === 'finance' && p.exportAllowed === true
  const name = stop ? row.name : plain(ctx, p.name, 24, '请填写 1 至 24 字的工作称呼')
  const expiresAt = stop ? row.expiresAt : p.expiresAt
  if (!Number.isSafeInteger(expiresAt) || (!stop && expiresAt !== 0 && expiresAt <= ctx.now)) {
    ctx.fail('INVALID_EXPIRY', '请选择未来的有效期')
  }
  if (row && !stop && row.enabled && row.role === role && row.name === name && row.expiresAt === expiresAt &&
      (row.exportAllowed===true)===exportAllowed) {
    ctx.fail('UNCHANGED', '权限没有变化')
  }
  const next = { appid: ctx.appid, scope: ctx.scope, name, role, enabled: !stop, expiresAt, exportAllowed,
    updatedAt: ctx.now, updatedBy: ctx.actorId, version: (row?.version || 0) + 1 }
  const token = ctx.key('staff', ctx.appid, ctx.scope, ctx.actorId, id, JSON.stringify([name, role, !stop, expiresAt, next.version, reason, exportAllowed]))
  return { row, next, id, reason, token }
}

async function preview(ctx, p) {
  guard(ctx)
  const { row, next, id, token } = await changeSet(ctx, p)
  ctx.audit({ targetId: id, summary: '预览人员调整' })
  return { before: row ? present(ctx, row) : null, after: present(ctx, { ...next, _id: id }), token }
}

async function assign(ctx, p) {
  guard(ctx)
  return ctx.atomic(async tx => {
    const { row, next, id, reason, token } = await changeSet(ctx, p, tx)
    if (token !== p.token) ctx.fail('STALE', '授权信息已变化，请重新预览')
    const old = !row ? '未授权' : row.enabled ? roleName(row.role) : '已停用'
    const change = next.exportAllowed ? ' · 允许导出' : row?.exportAllowed ? ' · 撤销导出' : ''
    ctx.audit({ targetId: id, reason, summary: old + ' 改为 ' + (next.enabled ? roleName(next.role) : '已停用') + change })
    // This is a read optimization for discovering the first staff account.
    // The gateway still checks the individual row on every privileged operation.
    const config = await ctx.read('configs','runtime',tx)
    const {_id,staffEnabled,staffCandidates,...rest}=config||{version:0}
    const known = new Set((Array.isArray(staffCandidates)?staffCandidates:[]).filter(validId))
    if (next.enabled) known.add(id)
    else known.delete(id)
    if (known.size>100) ctx.fail('STAFF_LIMIT','最多保留 100 位工作人员，请先停用无效人员')
    await ctx.ref('configs','runtime',tx).set({data:{...rest,staffCandidates:[...known]}})
    await ctx.ref('staff', id, tx).set({ data: next })
    return { target: short(id), version: next.version, dev: ctx.dev }
  })
}
async function auditList(ctx, p) {
  guard(ctx)
  const where = {appid:ctx.appid,scope:ctx.scope}
  if (p.status) {
    if (!['started','completed','failed'].includes(p.status)) ctx.fail('BAD_STATUS', '请选择处理结果')
    where.status = p.status
  }
  if (p.keyword) {
    const keyword = typeof p.keyword === 'string' && p.keyword.trim()
    if (!keyword || !/^[\w.:-]{1,100}$/.test(keyword)) ctx.fail('BAD_KEYWORD', '请输入操作号、动作名或目标编号')
    const q = ctx.db.command
    where.lookup = q.or([{ requestId: keyword }, { targetId: keyword }, { action: keyword },
      ...(validId(keyword) ? [{ actorId: keyword }] : [])])
  }
  const { lookup, ...base } = where
  const filter = !lookup ? base : ctx.db.command.and([base,lookup])
  const data = await page(ctx, 'audit', filter, p.cursor, 'createdAt')
  return { ...data, items: data.items.filter(r => inScope(ctx,r)).map(r => ({
    id: r._id, action: clean(r.action, 65), who: short(r.actorId), roleText: roleName(r.role),
    requestId: typeof r.requestId === 'string' && /^[\w.-]{1,80}$/.test(r.requestId) ? r.requestId : '',
    target: validId(r.targetId) ? short(r.targetId) : clean(r.targetId, 64),
    reason: clean(r.reason), status: r.status, createdAt: r.createdAt, summary: clean(r.summary, 160),
    updatedAt: r.updatedAt || r.createdAt, code: clean(r.code, 42)
  })) }
}
// Static host allow-list. No request may add another service or deploy a build.
function createAccess({services}) {
  if (!Array.isArray(services) || services.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id))) {
    throw Error('Invalid service ids')
  }
  const ids = [...new Set(services)]
  const deploymentEvidence = (ctx, manifest) => readEvidence(ctx, manifest, ids)
  async function versions(ctx) {
    guard(ctx)
    // A deployment manifest can be set by the release process only. Do not infer
    // the live mini-program version or the activity rules from our own function.
    const [manifest,runtime] = await Promise.all([ctx.read('configs', 'deployment_manifest'),ctx.read('configs','runtime')])
    const evidence = deploymentEvidence(ctx,manifest)
    if (runtime && Number.isSafeInteger(runtime.version) && runtime.version > 0 &&
        (!runtime.appid || runtime.appid===ctx.appid) && (!runtime.scope || runtime.scope===ctx.scope)) {
      Object.assign(evidence.functions.find(x=>x.id==='rules'),{version:String(runtime.version),at:ctx.now})
    }
    return { ...evidence, dev:ctx.dev, asOf:ctx.now }
  }
  return { deploymentEvidence, ROLES, labels, DAY, validId, short, clean, plain, guard, page, isStaff, isActive, inScope,
    actions: {
      'staff.list': { roles: ['owner'], run: staffList },
      'staff.preview': { roles: ['owner'], run: preview },
      'staff.assign': { roles: ['owner'], write: true, run: assign },
      'audit.list': { roles: ['owner'], run: auditList },
      'studio.version': { roles: ['owner'], run: versions }
    }
  }
}
module.exports = { createAccess }

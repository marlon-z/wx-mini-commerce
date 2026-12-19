'use strict'

const FLAGS = ['cloud','client','review','compatible','migration','rollback','cloudOnly']
const FIELDS = ['version','minimum','notes',...FLAGS]

function versionParts(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw Error('请使用完整的正式版本号')
  }
  const parts = version.split('.').map(Number)
  if (!parts.every(Number.isSafeInteger)) throw Error('版本号超出范围')
  return parts
}

function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  return Math.sign(a[0]-b[0] || a[1]-b[1] || a[2]-b[2])
}

const isText = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f]/.test(value)
const isList = value => Array.isArray(value) && value.every(isText)
const isDiff = diff => diff && typeof diff.client === 'boolean' &&
  ['server','services','unregistered','incompatible'].every(key=>isList(diff[key]))

// Fail closed on a newer schema. An unfamiliar requirement may affect rollout.
function validateRelease(raw, expectedVersion) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).length !== FIELDS.length || !FIELDS.every(key=>Object.hasOwn(raw,key)) ||
      !FLAGS.every(key=>typeof raw[key] === 'boolean') || !isList(raw.notes) || !raw.notes.length) {
    throw Error('版本声明缺失或格式错误')
  }
  if (raw.version !== expectedVersion || compareVersions(raw.minimum,raw.version) >= 0) {
    throw Error('版本声明与发行版本或最低版本不符')
  }
  if (raw.client !== raw.review || (raw.cloudOnly && !raw.cloud)) {
    throw Error('版本声明的客户端提审或云端更新要求冲突')
  }
  return raw
}

// The host supplies every release in (current, target] from trusted tags, plus
// a static diff from the pinned tree. Missing tags must never be filtered out.
function assessUpdate({current,target,releases,diff}={}) {
  const result = {
    current,target,level:'blocked',notes:[],reasons:[],cloud:false,client:false,
    review:false,compatible:true,migration:false,rollback:true,cloudOnly:false,minimum:'',services:[]
  }
  const {reasons} = result
  try {
    const direction = compareVersions(target,current)
    if (direction < 0) throw Error('旧版本请使用已验收的回退包')
    if (direction === 0) {
      if ((releases !== undefined && (!Array.isArray(releases) || releases.length)) ||
          (diff !== undefined && (!isDiff(diff) || diff.client || diff.server.length ||
            diff.services.length || diff.unregistered.length || diff.incompatible.length))) {
        throw Error('相同版本存在未确认的差异')
      }
      result.level = 'current'
      return result
    }
    if (!isDiff(diff)) throw Error('缺少完整的文件、接口或服务检查结果')
    result.services = [...new Set(diff.services)].sort()
    result.client = result.review = diff.client
    result.cloud = diff.server.length > 0 || result.services.length > 0
    if (diff.incompatible.length) {
      result.compatible = false
      reasons.push('接口版本有变化，请先核对兼容性')
    }
    if (diff.unregistered.length) reasons.push('存在未登记的服务依赖')
    if (!Array.isArray(releases) || !releases.length) throw Error('缺少升级路径中的版本声明')
    const steps = releases.map(entry=>validateRelease(entry,entry?.version))
      .sort((a,b)=>compareVersions(a.version,b.version))
    let previous = current
    for (const step of steps) {
      if (compareVersions(step.version,previous) <= 0) throw Error('版本声明重复或超出升级范围')
      previous = step.version
      if (!result.minimum || compareVersions(step.minimum,result.minimum) > 0) result.minimum = step.minimum
      result.notes.push(...step.notes)
      result.client ||= step.client
      result.review ||= step.review
      result.cloud ||= step.cloud
      result.migration ||= step.migration
      result.compatible &&= step.compatible
      result.rollback &&= step.rollback
    }
    if (previous !== target) throw Error('缺少目标版本的有效声明')
    result.notes = [...new Set(result.notes)]
    if (compareVersions(current,result.minimum) < 0) reasons.push('请先升级到 ' + result.minimum + ' 或更高的受支持版本')
    if (diff.client && !steps.some(step=>step.client)) reasons.push('客户端文件有变动，版本声明未注明提审')
    if (result.cloud && !steps.some(step=>step.cloud)) reasons.push('云端文件有变动，版本声明未注明部署')
    if (result.cloud && !result.services.length) reasons.push('未确认受影响的云服务')
    if (!result.compatible && !diff.incompatible.length) reasons.push('新版不兼容当前版本')
    if (result.migration) reasons.push('请先完成数据迁移评估')
    if (!result.rollback) reasons.push('请先确认可用的回退方案')
    if (!reasons.length) {
      result.level = result.review ? 'review' : 'direct'
      result.cloudOnly = result.cloud && steps.every(step=>step.cloudOnly)
    }
  } catch (error) {
    // Missing evidence must never be displayed as "no submission required".
    for (const key of ['cloud','client','review','migration']) {
      if (!result[key]) result[key] = null
    }
    if (result.compatible) result.compatible = null
    result.rollback = null
    reasons.push(error.message)
  }
  return result
}

module.exports = { assessUpdate, compareVersions, validateRelease }

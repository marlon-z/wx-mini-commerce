'use strict'
// Offline source and route gate. Never infer cloud deployment from local files.
const fs = require('node:fs')
const path = require('node:path')
const {collect,validate,buildInfo,checkBuildInfo} = require('./client-files')
const contract = require('../contracts/console.json')

function audit(folder) {
  const root = fs.realpathSync(folder)
  const files = collect()
  const failures = []
  const report = { checked:0, failures, cloud:'未联调', requiredActions:contract.requiredActions }
  let pages
  try { pages = validate(root) } catch(e) {
    failures.push(e.message)
    return report
  }
  try {
    Object.assign(report,checkBuildInfo(fs.readFileSync(path.join(root,buildInfo),'utf8')))
  } catch(e) { failures.push(e.message) }
  for(const page of contract.pages) {
    if(!pages.includes(page)) failures.push('未注册页面 '+page)
  }
  for(const [name,source] of files) {
    if(!name.startsWith('admin/') && !name.startsWith('pages/') &&
       !name.startsWith('templates/') && !name.startsWith('components/')) continue
    const target = path.join(root,name)
    report.checked++
    if(!fs.existsSync(target) || !fs.readFileSync(target).equals(fs.readFileSync(source))) {
      failures.push('公共文件缺失或被改写 '+name)
    }
  }
  const member = pages.filter(page=>!page.startsWith('admin/') && page!=='pages/orders/index')
  // The application may keep its own benefit cards, advertising and checkout controller.
  const hasFramework = member.some(page=>{
    const markup = fs.readFileSync(path.join(root,page+'.wxml'),'utf8')
    const style = fs.readFileSync(path.join(root,page+'.wxss'),'utf8')
    return /templates\/membership\.wxml/.test(markup) && /templates\/membership\.wxss/.test(style) &&
      contract.requiredTemplates.every(id=>markup.includes('is="'+id+'"') || markup.includes("is='"+id+"'"))
  })
  if(!hasFramework) failures.push('会员页缺少公共选卡、服务入口或支付确认模板')
  for (const entry of ['app.wxss','admin/application.js']) {
    const file = path.join(root,entry)
    if(!fs.existsSync(file)) failures.push('缺少宿主入口 '+entry)
    else if(entry==='app.wxss' && /--cm-[a-z-]+\s*:|\.adm-(?:page|btn|card|link)\b/.test(fs.readFileSync(file,'utf8'))) {
      failures.push('全局样式覆盖公共后台 '+entry)
    }
  }
  return report
}
function verify(folder) {
  const result = audit(folder)
  if(result.failures.length) throw Error(result.failures.join('\n'))
  return result
}
if(require.main===module) {
  if(!process.argv[2]) throw Error('node tools/verify-console.js MINIPROGRAM_ROOT')
  const report = audit(process.argv[2])
  console.log(JSON.stringify(report,null,2))
  if(report.failures.length) process.exitCode=1
}
// The host supplies its authenticated admin adapter. This helper cannot select a tenant,
// invoke a write action or infer that the responses came from a live deployment.
async function probe(invoke) {
  const reply=await invoke('profile')
  const profile=reply?.profile
  if(!reply?.ok || profile?.role!=='owner' || !Array.isArray(profile.permissions)) {
    throw Error('请使用本应用负责人账号核验完整权限')
  }
  const missing=contract.requiredActions.filter(name=>!profile.permissions.includes(name))
  async function read(name) {
    if(missing.includes(name))return null
    const response=await invoke(name)
    if(!response?.ok || response.profile?.role!=='owner' ||
       response.profile.actorId!==profile.actorId)return null
    return response.data
  }
  const [summary,health]=await Promise.all([read('studio.overview'),read('ops.health')])
  const overview=summary && Number.isFinite(summary.asOf) && summary.money &&
    !summary.failed?.length && !summary.partial ? '可读取' : '未取得完整汇总'
  const sample=health?.resources
  const hasMetric=sample && ['calls','databaseMB','storageMB','reads','writes','used'].some(
    field=>Number.isFinite(sample[field]) && sample[field]>=0)
  const resources=hasMetric && Number.isFinite(health.asOf) && Number.isFinite(sample.fetchedAt) &&
    sample.fetchedAt>0 && sample.fetchedAt<=health.asOf && health.asOf-sample.fetchedAt<900000
    ? '可读取':'未取得有效样本'
  return {missing,overview,resources}
}
module.exports={audit,verify,probe}

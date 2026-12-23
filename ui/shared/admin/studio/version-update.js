'use strict'
const {stamp}=require('./page')
const {serviceVersions}=require('../service-versions')
const titles={
  unknown:'版本待核实',current:'已与升级计划一致',direct:'可直接升级',
  review:'需提交微信审核',blocked:'需专项处理'
}
const tasks={
  queued:'等待发布工具执行',running:'升级任务执行中',ready:'候选包已生成',
  deployed:'云端已部署',failed:'升级任务失败',cancelled:'升级任务已撤回'
}
const serviceNames=Object.fromEntries(serviceVersions([]).map(s=>[s.id,s.label]))
const known=(obj,id)=>typeof id==='string'&&Object.prototype.hasOwnProperty.call(obj,id)
const version=v=>typeof v==='string' && /^\d+\.\d+\.\d+$/.test(v)?v:''
const lines=rows=>Array.isArray(rows)?rows.filter(s=>typeof s==='string'&&s.trim()):[]
const choice=(v,yes='需要',no='无需')=>v===true?yes:v===false?no:'待核实'
const impact=source=>[
  {label:'云端更新',value:choice(source.cloud)},
  {label:'客户端更新',value:choice(source.client)},
  {label:'微信提审',value:choice(source.review)}
]

// The release catalog informs the owner. Only a separate verified plan may
// authorize a deployment. Older servers ignore the optional check flag.
function presentCatalog(row,kitVersion,requested,offline,edition) {
  const current=version(kitVersion)
  const titles={idle:'尚未检查',current:'已是最新版本',available:'有新版本',unverified:'版本待核实',error:'检查未完成'}
  const source=row || {}
  const checked=Number.isSafeInteger(source.checkedAt)&&source.checkedAt>0?stamp(source.checkedAt):''
  const target=version(source.target)
  let state=known(titles,source.state)?source.state:'unverified'
  let reason=typeof source.reason==='string'?source.reason:''
  if(!row||offline) {
    state=requested?'error':'idle'
    reason=offline?'离线预览，连接管理服务后可检查更新':requested?'请先更新管理云函数':''
  } else if((state==='current'||state==='available')&&
      (!checked||!target||!current||source.current!==current||
       (edition.server && version(source.server)!==edition.server) ||
       (state==='current' && (edition.state!=='active'||edition.effective!==target)))) {
    state='unverified'
    reason='请重新检查版本'
  }
  const title=state==='available'&&source.cloud===true&&source.client===false?'云端待更新':titles[state]
  return {state,title,current,target:['current','available'].includes(state)?target:'',checked,reason,
    impact:state==='available'?impact(source):[]}
}

function taskView(task) {
  if(!task)return null
  const title=known(tasks,task.state)?tasks[task.state]:'状态待核实'
  const mode=task.mode==='cloud'?'仅云端':task.mode==='full'?'完整升级':''
  return {title,mode,state:known(tasks,task.state)?task.state:'',failed:task.state==='failed',message:typeof task.message==='string'?task.message:'',
    when:task.at?stamp(task.at):''}
}

// A checked catalog, the installed client and the deployed services can be
// different. Render the server verdict and never guess from version numbers.
function presentUpdate(row,writable) {
  const source=row || {}
  const current=version(source.current),target=version(source.target)
  const checked=Number.isSafeInteger(source.checkedAt)&&source.checkedAt>0?stamp(source.checkedAt):''
  let level=known(titles,source.level)?source.level:'unknown'
  if(level!=='blocked' && !(checked && current && target))level='unknown'
  if(level==='current' && current!==target)level='unknown'
  const task=source.task
  const proof=writable && typeof source.planId==='string' && /^[0-9a-f]{64}$/.test(source.planId)
  const checking=source.checking===true
  const active=task && ['queued','running'].includes(task.state)
  const pending=checking || task && !['failed','cancelled','deployed'].includes(task.state)
  const full=!!(proof && !pending && source.canRequest===true && ['direct','review'].includes(level))
  const cloudOnly=full && level==='review' && source.cloudOnly===true && source.cloud===true &&
    source.compatible===true && !(task?.mode==='cloud' && task.state==='deployed')
  const cancel=!!(proof && source.canCancel===true && task?.state==='queued')
  const reasons=lines(source.reasons)
  const notes=lines(source.notes)
  if(level==='unknown' && !reasons.length)reasons.push('暂无可核实的版本记录，请先同步发布信息。')
  const services=lines(source.services).map(id=>serviceNames[id]).filter(v=>typeof v==='string')
  const next=level==='blocked'?'请先查看升级方案，完成兼容性检查。':
    level==='review'?'客户端需审核通过并发布后生效。':
      level==='direct'?'无需重新提交微信审核。':''
  return {
    level,title:checking?'正在检查新版':
      level==='unknown' && source.localBuild===true && current?'本机构建 '+current:titles[level],
    current:source.localBuild===true?'':current,target,checked,notes,reasons,next:checking?'稍后刷新进度，无需重复提交。':next,
    remote:source.remote===true,checking,active:!!active,
    refreshOnly:!!(checking||active||(task?.state==='ready'&&level==='review')),
    task:taskView(task),full,cloudOnly,cancel,
    hasPlan:level==='blocked'||level==='review'||level==='direct'||notes.length>0,
    impact:impact(source),
    details:[
      {label:'影响服务',value:services.join('、')||choice(source.cloud,'待核实','无')},
      {label:'兼容旧客户端',value:choice(source.compatible,'是','否')},
      {label:'迁移数据',value:choice(source.migration)},
      {label:'支持回退',value:choice(source.rollback,'是','否')},
      {label:'最低兼容版本',value:version(source.minimum)||'待核实'}
    ]
  }
}
function confirmation(update,mode,dev){
  const environment=dev?'开发区':'正式区'
  const target=environment+' · '+(update.target || '当前任务')
  if(mode==='cancel')return ['撤回排队任务？',target+'\n仅可撤回尚未执行的任务。','确认撤回',true]
  const cloud=mode==='cloud'
  const preparing=!cloud && update.level==='review' && update.remote
  if(preparing)return ['准备新版？',target+'\n仅生成候选包，提审并发布后客户端才生效。','准备新版']
  const notice=cloud?'仅更新兼容的云端服务，客户端仍需单独提审。':
    update.level==='review'?'客户端需提交微信审核，通过后发布。':'无需重新提交微信审核。'
  return [cloud?'仅升级兼容云端？':'确认发起升级？',target+'\n'+notice+'\n确认后交由发布工具执行。','发起升级']
}
module.exports={presentUpdate,presentCatalog,confirmation}

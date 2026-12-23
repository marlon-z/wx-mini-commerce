'use strict'
const {runtimeEdition}=require('./edition')

const { assessUpdate } = require('./update-policy')
const {dispatcher}=require('./commerce-dispatch')
const {createReleaseCheck}=require('./release-check')
const checkRelease=createReleaseCheck()
const {randomBytes}=require('node:crypto')
const CHECK_WINDOW=30*60*1000

// One private configs document per application and environment. The trusted
// release tool owns the proposal and deployment result. The owner can only
// queue a reviewed plan or withdraw its pending task, never supply code.
const document = 'commerce_update'
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const version = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value)
const timestamp = (value,now) => Number.isSafeInteger(value) && value>0 && value<=now
const states = ['queued','running','ready','deployed','failed','cancelled']
const retryable = ['failed','cancelled']
const invalidPlan = ctx => ctx.fail('STALE','升级计划已变化，请重新检查')

function updateActions(access,services,remote=dispatcher,catalog=checkRelease) {
  const {guard,clean,inScope,validId,DAY}=access
  function authorized(ctx) {
    guard(ctx)
    if(!validId(ctx.ownerId)||ctx.ownerId!==ctx.actorId)ctx.fail('FORBIDDEN','请由负责人操作')
  }
  function checking(ctx,row) {
    return inScope(ctx,row) && !!row.probe && timestamp(row.probe.at,ctx.now) &&
      row.probe.at>ctx.now-CHECK_WINDOW && validId(row.probe.id)
  }
  // A network timeout is ambiguous. Keep the committed request visible. A
  // stale probe may be replaced, a queued update must be withdrawn explicitly.
  async function dispatch(ctx,send,job) {
    try {await send({...job,scope:ctx.scope,base:ctx.commerce.version,baseHash:ctx.commerce.sha256})}
    catch {ctx.fail('DISPATCH_UNKNOWN','未确认远程任务，请刷新查看进度')}
  }

  async function check(ctx,p={}) {
    authorized(ctx)
    if(Object.keys(p).length)ctx.fail('BAD_REQUEST','请重新检查版本')
    const send=remote()
    if(!send||!version(ctx.commerce?.version)||!digest(ctx.commerce.sha256))ctx.fail('DISABLED_CI','未配置远程更新')
    const id=randomBytes(16).toString('hex')
    const result=await ctx.atomic(async tx=>{
      const row=await ctx.read('configs',document,tx)
      if(row&&!inScope(ctx,row))invalidPlan(ctx)
      if(checking(ctx,row)||['queued','running'].includes(row?.task?.state))ctx.fail('PENDING_CI','已有任务执行中')
      // Do not lose a pending client release on a second check.
      if(['ready','deployed'].includes(row?.task?.state)&&row.releases?.some(s=>s.review)&&
         (row.target!==ctx.commerce.version||process.env.COMMERCE_RELEASED_CLIENT!==row.target))ctx.fail('REVIEW_PENDING','请先核对待发布客户端')
      const probe={id,at:ctx.now,actor:ctx.actorId,base:ctx.commerce.version,baseSha256:ctx.commerce.sha256}
      ctx.audit({targetId:id,summary:'商业系统 '+probe.base,reason:'检查商业系统更新'})
      const ref=ctx.ref('configs',document,tx)
      if(row)await ref.update({data:{probe:ctx.db.command.set(probe)}})
      else await ref.set({data:{appid:ctx.appid,scope:ctx.scope,probe}})
      return {checking:true}
    })
    const current=await ctx.read('configs',document)
    if(current?.probe?.id===id)await dispatch(ctx,send,{id,operation:'check'})
    return result
  }

  function matches(ctx,row) {
    if (!inScope(ctx,row) || row.schema!==1 || !version(row.base) || !version(row.target) ||
        !digest(row.baseSha256) || !digest(row.sha256) || !timestamp(row.checkedAt,ctx.now) ||
        !Array.isArray(row.releases) || (row.base===row.target)!==(row.baseSha256===row.sha256) ||
        !digest(row.planId) || typeof row.commit!=='string' || !/^[0-9a-f]{40}$/.test(row.commit)) return false
    const task=row.task
    if (task!=null && (!validId(task.id) || !states.includes(task.state) ||
        !['full','cloud'].includes(task.mode) || !timestamp(task.at,ctx.now) || task.at<row.checkedAt ||
        typeof task.message!=='string' || row.base===row.target)) return false
    const pin=ctx.commerce
    return pin && ((pin.version===row.base && pin.sha256===row.baseSha256) ||
      (['running','ready','deployed'].includes(task?.state) && pin.version===row.target && pin.sha256===row.sha256))
  }

  const taskView = task => task ? {
    mode:task.mode,state:task.state,at:task.at,message:clean(task.message)
  } : null

  function evaluate(ctx,row,client,snapshot=false,envVersion='') {
    const unknown = reason => ({level:'unknown',reasons:[reason],canRequest:false,canCancel:false})
    if (!matches(ctx,row) || typeof assessUpdate!=='function' ||
        (snapshot && (row.base!==row.target || row.task))) return unknown('请先同步商业系统版本记录')
    const {base:current,target,releases,diff,checkedAt,planId,task}=row
    const result={current,target,checkedAt,task:taskView(task),planId:'',canRequest:false,canCancel:false}
    const cancel=task?.state==='queued' && digest(planId)
    if (cancel) Object.assign(result,{canCancel:true,planId})
    const expired=ctx.now-checkedAt>=DAY
    const completed=['ready','deployed'].includes(task?.state)
    const installed=runtimeEdition(ctx.commerce,client)
    const effective=installed.state==='active'&&installed.effective===current
    if (client!==current && !effective && !(client===target && completed) && !(row.remote&&client===row.remote.client)) {
      return {...unknown('本机版本与升级计划不符，请重新核对'),...result}
    }
    if (!(current===target && diff===undefined) &&
        (!Array.isArray(diff?.services) || !diff.services.every(id=>services.includes(id)))) {
      return {...unknown('未能核实受影响的服务'),...result}
    }
    const verdict=assessUpdate({current,target,releases,diff})
    if (verdict.level==='current' && Array.isArray(row.currentNotes)) {
      verdict.notes=row.currentNotes.filter(s=>typeof s==='string').slice(0,20)
    }
    // A candidate, a cloud receipt and a published mini program are distinct.
    // The client-reported channel can refine display, never grant write access.
    const needsReview=completed && verdict.level==='review' && !(client===target && envVersion==='release')
    const expiry='版本记录已过期，请重新同步'
    if (expired && !needsReview) return {...unknown(expiry),...result}
    if (needsReview) {
      const message=client===target?'本机已载入新版，正式使用前需通过微信审核并发布':
        task.mode==='cloud'?'云端已部署，请准备客户端并提交微信审核':
          '客户端需提交微信审核，通过后发布'
      verdict.reasons.push(message)
      if (expired) verdict.reasons.push(expiry)
    } else if (completed && (verdict.level==='review' || (task.state==='deployed' && verdict.level==='direct'))) {
      return {...result,...assessUpdate({current:target,target,releases:[]})}
    }
    if (!snapshot && ['direct','review'].includes(verdict.level) && (!task || retryable.includes(task.state))) {
      if(!!row.remote!==!!remote())verdict.reasons.push('请重新检查更新')
      else if (digest(row.artifacts)) {
        result.planId=planId
        result.canRequest=true
      } else verdict.reasons.push('请先用发布工具核对当前包和候选包')
    }
    return {...verdict,...result,
      notes:verdict.notes.map(s=>clean(s)).slice(0,20),
      reasons:verdict.reasons.map(s=>clean(s)).slice(0,12)}
  }

  async function versions(ctx,p={}) {
    guard(ctx)
    if(Object.hasOwn(p,'checkRelease')){
      authorized(ctx)
      if(typeof p.checkRelease!=='boolean'||!version(p.kitVersion)||
         Object.keys(p).some(key=>!['kitVersion','envVersion','checkRelease'].includes(key))){
        ctx.fail('BAD_REQUEST','请重新检查版本')
      }
    }
    const [snapshot,row]=await Promise.all([
      access.actions['studio.version'].run(ctx,p),
      ctx.commerce ? ctx.read('configs',document) : null
    ])
    const prior=p.kitVersion?{...snapshot,edition:runtimeEdition(ctx.commerce,p.kitVersion)}:snapshot
    if (!ctx.commerce) return {...prior,update:null}
    const update=evaluate(ctx,row??ctx.commerce.snapshot,p.kitVersion,row==null,p.envVersion)
    if (!remote() && !row?.task && !row?.probe && !matches(ctx,row) &&
        ctx.commerce.channel==='development' && version(ctx.commerce.version) &&
        digest(ctx.commerce.sha256) && p.kitVersion===ctx.commerce.version) {
      Object.assign(update,{localBuild:true,current:ctx.commerce.version,
        reasons:['尚未同步正式发行记录，远程升级未启用。']})
    }
    if(remote()) {
      update.remote=true
      update.checking=checking(ctx,row)
      if(row?.remote?.skipped?.length && update.level==='current' &&
          /^v\d+\.\d+\.\d+$/.test(row.remote.skipped[0])){
        update.level='blocked'
        update.reasons=['新版 '+row.remote.skipped[0]+' 需要适配后再升级']
      }
      if(update.checking||row?.probe||row?.checkFailure) {
        update.level='unknown'
        update.reasons=[update.checking?'正在检查更新':row?.probe?'检查超时，请重新检查':'本次检查未完成，请重试']
        update.canRequest=false
        update.planId=''
      }
    }
    // Reading official releases is independent of the deployment workflow.
    // Keep the legacy update response and every pending task intact.
    if(!update.remote && version(p.kitVersion) && version(ctx.commerce.version) && digest(ctx.commerce.sha256)){
      return {...prior,update,catalog:await catalog(ctx,p.kitVersion,p.checkRelease===true)}
    }
    return {...prior,update}
  }

  async function request(ctx,p={}) {
    authorized(ctx)
    if (!digest(p.planId) || !['full','cloud','cancel'].includes(p.mode) ||
        Object.keys(p).some(k=>k!=='planId' && k!=='mode')) ctx.fail('BAD_REQUEST','请核对升级选项')
    const send=remote()
    const nonce=randomBytes(16).toString('hex')
    let job
    const result=await ctx.atomic(async tx=>{
      const row=await ctx.read('configs',document,tx)
      if (!matches(ctx,row) || p.planId!==row.planId) invalidPlan(ctx)
      const cancel=p.mode==='cancel'
      const proposal=evaluate(ctx,row,ctx.commerce.version)
      if (cancel) {
        if (!proposal.canCancel) invalidPlan(ctx)
      } else {
        if (!proposal.canRequest || row.probe || row.checkFailure || (!!row.remote!==!!send)) invalidPlan(ctx)
        if (p.mode==='cloud' && !(proposal.level==='review' && proposal.cloudOnly &&
            proposal.cloud && proposal.compatible)) invalidPlan(ctx)
      }
      const task=cancel
        ? {id:row.task.id,mode:row.task.mode,state:'cancelled',at:ctx.now,message:''}
        : {id:ctx.key(ctx.requestId,ctx.actorId,p.planId),mode:p.mode,state:'queued',at:ctx.now,message:''}
      if(!cancel&&send){
        task.actor=ctx.actorId
        task.id=nonce
        job={id:nonce,operation:'execute',target:row.target}
      }
      const reason=cancel?'撤回排队中的升级任务':p.mode==='cloud'?'仅更新兼容云端':'申请完整升级'
      ctx.audit({targetId:task.id,summary:'商业系统 '+row.base+' → '+row.target,reason})
      // Replace the nested object completely, including a previous null or
      // terminal task. Do not accidentally merge a previous worker's fields.
      await ctx.ref('configs',document,tx).update({data:{task:ctx.db.command.set(task)}})
      return {task:taskView(task)}
    })
    if(job){
      const current=await ctx.read('configs',document)
      if(current?.task?.id===nonce&&current.task.state==='queued')await dispatch(ctx,send,job)
    }
    return result
  }

  return {
    'studio.check':{roles:['owner'],write:true,run:check},
    'studio.version':{roles:['owner'],run:versions},
    'studio.update':{roles:['owner'],write:true,run:request}
  }
}

module.exports={updateActions}

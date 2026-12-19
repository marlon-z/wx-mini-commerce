'use strict'
// Projects may supply facts used by their own compensation policy. The
// standard policy never opens a usage, campaign or gift collection.
function ruleAt(rule,now) {
  if(rule && rule.effectiveAt>now) return rule.previous||{}
  return rule||{}
}
function createMemberAdmin({
  trade,sourceNames={paid:'购买',manual:'人工授权',compensation:'售后补偿',multiple:'多种来源',unknown:'历史不明'},
  tierNames={forever:'永久会员',free:'免费用户',unknown:'定期会员'},
  legacyGift=()=>false, extras=()=>({}), details=()=>({}), giftSummary=()=>null,
  allowance=()=>({bonus:0}), bonus:bonusConfig, recheck=()=>false, afterRevoke=()=>{}, permanentId
}) {
  const { DAY,day,time,fee,query,range,orderNumber,validUser,requireRole,mask,maskedRef,belongs,reason,orderView,nextToken,receipts }=trade.core
  const {orders:{getOrder},rollup}=trade
  const sourceOf = g=> (g.source && Object.hasOwn(sourceNames,g.source) && g.source) ||
    (g.source ? 'unknown' : legacyGift(g.orderId)?'gift':orderNumber(g.orderId)?'paid':'unknown')
  const recordKey = id=>typeof id==='string' && /^[a-f0-9]{32}$/.test(id)
  function describe(ctx,rights) {
    const grants=Array.isArray(rights?.grants)?rights.grants:[]
    const permanent=!!rights?.permanent,expiresAt=time(rights?.expiresAt)
    const active=permanent || expiresAt>ctx.now
    const {member,annualUntil}=ctx.member.grantHistory?.(rights,ctx.now)||{}
    const tier=permanent?'forever':active?member?.memberTier||'unknown':'free'
    const sources=new Set(grants.filter(g=>!permanent||g.days===0).map(sourceOf))
    if(permanent&&rights?.priorEntitlement?.permanent || !permanent&&rights?.priorEntitlement?.expiresAt) sources.add('unknown')
    const source=sources.size===1?[...sources][0]:sources.size>1?'multiple':'unknown'
    const dates=grants.map(g=>time(g.paidAt)).filter(Boolean)
    const payments=grants.filter(g=>sourceOf(g)==='paid').map(g=>time(g.paidAt)).filter(Boolean)
    return {
      id:rights?._id||'',user:maskedRef(rights?._id),permanent,expiresAt,active,tier,
      title:!active && expiresAt?'已到期':tierNames[tier]||'定期会员',
      source,sourceText:sourceNames[source],sources:[...sources],annualUntil:time(annualUntil),
      firstAt:dates.length?Math.min(...dates):0,firstPaid:payments.length?Math.min(...payments):0,
      lastPaid:payments.length?Math.max(...payments):0,
      expiring:!permanent&&active&&expiresAt<=ctx.now+7*DAY,
      nextTierAt:time(member?.tierRefreshAt),creditCount:grants.length }
  }
  function memberStats(ctx,raw,period) {
    const data={active:0,permanent:0,expiring:0,newMembers:0,sources:{}}
    for(const r of raw){
      const v=r.id?r:describe(ctx,r)
      if(v.active)data.active++
      if(v.permanent) {
        data.permanent++
        data.sources[v.source]=(data.sources[v.source]||0)+1
      }
      if(v.expiring)data.expiring++
      if(v.firstAt>=period.from&&v.firstAt<period.to)data.newMembers++
    }
    return data
  }

  const memberFields='_id grants permanent expiresAt priorEntitlement appid scope'
  const saleFields='_id appid env openid protocol activeTradeId paidTradeId tradeIds payments price state platformId paidAt paymentVerifiedAt'
  const wantsHistory=p=>['firstPaid','lastPaid'].some(k=>p.sort===k||p.dateField===k)
  function memberSource(ctx,paid){
    return {kind:'members',key:paid?'with-history':'basic',label:'会员汇总',
      async page(cursor){
        if(cursor?.stage==='orders'){
          const cmd=ctx.db.command
          const where=cmd.and([{appid:ctx.appid,env:0},cmd.or([{paidAt:cmd.gt(0)},{'payments.paidAt':cmd.gt(0)}])])
          const page=await rollup.page(ctx,'orders',where,cursor.id,saleFields)
          const items=[]
          for(const o of page.rows){
            if(!belongs(ctx,o))continue
            const times=receipts(o).filter(r=>!r.conflict&&r.paidAt).map(r=>r.paidAt)
            if(times.length)items.push({paidFor:ctx.key(o.openid),first:Math.min(...times),last:Math.max(...times)})
          }
          return {items,scanned:page.rows.length,next:page.next?{stage:'orders',id:page.next}:null}
        }
        const {rows,next}=await rollup.page(ctx,'rights',{},cursor?.id,memberFields)
        const items=rows.filter(r=>validScope(ctx,r)).map(r=>describe(ctx,r))
        const history=paid&&items.length
        if(history&&!next&&!cursor&&items.length<80){
          const orders=await this.page({stage:'orders',id:''})
          return {items:items.concat(orders.items),scanned:rows.length+orders.scanned,next:orders.next}
        }
        return {items,scanned:rows.length,next:next?{stage:'members',id:next}:history?{stage:'orders',id:''}:null}
      }
    }
  }
  function combine(items) {
    const people=new Map()
    for(const v of items){
      if(!v.paidFor){people.set(v.id,{...v});continue}
      const person=people.get(v.paidFor)
      if(person){
        person.firstPaid=Math.min(person.firstPaid||v.first,v.first)
        person.lastPaid=Math.max(person.lastPaid,v.last)
      }
    }
    return [...people.values()]
  }
  async function totals(ctx,period) {
    const data=await rollup.load(ctx,memberSource(ctx,false))
    return data.truncated?{truncated:true}:memberStats(ctx,data.items,period)
  }
  async function build(ctx,p){
    requireRole(ctx)
    return rollup.run(ctx,p,memberSource(ctx,wantsHistory(p)))
  }
  async function list(ctx,p) {
    requireRole(ctx)
    const period=range(ctx,p,1,366)
    const paid=wantsHistory(p)
    const filter=r=>{
      if(p.source&&p.source!==r.source)return false
      if(p.card&&r.tier!==p.card)return false
      if(p.dateField && ['firstPaid','lastPaid','firstAt'].includes(p.dateField) &&
        !(r[p.dateField]>=period.from&&r[p.dateField]<period.to))return false
      switch (p.filter) {
        case 'permanent':return r.permanent
        case 'expiring':return r.expiring
        case 'expired':return !r.active&&!!r.expiresAt
        case 'active':return r.active
        case 'trial':return r.tier==='trial'
        case 'term':return r.active&&!r.permanent
        case 'new':return r.firstAt>=period.from&&r.firstAt<period.to
        default:return true
      }
    }
    const fingerprint=ctx.key(ctx.actorId,p.source,p.card,p.filter,p.dateField,period.from,period.to,p.sort)
    if(p.cursor&&typeof p.cursor==='object'&&(!recordKey(p.cursor.after)||p.cursor.anchor!==ctx.key(fingerprint,p.cursor.after)))ctx.fail('CURSOR','请重新刷新会员列表')
    const continuing=p.cursor&&typeof p.cursor==='object'
    const result=continuing?{truncated:true,token:p.cursor.token}:await rollup.load(ctx,memberSource(ctx,paid),{refresh:p.refresh===true})
    if(result.truncated){
      const meta={truncated:true,token:result.token,scanned:result.scanned||0,asOf:result.asOf||0}
      if(paid)return {...meta,items:[],cursor:null}
      let candidates=result.first,after=result.firstNext?.id
      if(!candidates){
        const where=p.filter==='permanent'?{permanent:true}:{}
        const page=await rollup.page(ctx,'rights',where,p.cursor?.after,memberFields,80)
        candidates=page.rows.filter(r=>validScope(ctx,r)).map(r=>describe(ctx,r))
        after=page.next
      }
      const matching=candidates.filter(filter),items=matching.slice(0,20)
      const last=matching.length>20?items[items.length-1]?.id:after
      const cursor=last?{after:last,anchor:ctx.key(fingerprint,last),token:result.token}:null
      return {...meta,items,cursor}
    }
    const all=combine(result.items),items=all.filter(filter)
    const sortedBy=p.sort==='firstPaid'?'firstPaid':p.sort==='lastPaid'?'lastPaid':'firstAt'
    items.sort((a,b)=>b[sortedBy]-a[sortedBy]||a.id.localeCompare(b.id))
    const paged=nextToken(ctx,items,p.cursor,fingerprint)
    return {...paged,...memberStats(ctx,all,period),asOf:result.asOf,truncated:false}
  }

  const validScope=(ctx,r)=>!r||((r.appid===undefined||r.appid===ctx.appid)&&(r.scope===undefined||r.scope===ctx.scope))
  const identityOK=(ctx,proof)=>!!(proof && validScope(ctx,proof) && proof.appid===ctx.appid && time(proof.verifiedAt) && proof.verifiedAt<=ctx.now && proof.expiresAt>ctx.now)
  async function userFrom(ctx,p) {
    const q=typeof p.q==='string'?p.q.trim():''
    if(p.orderId) return {openid:(await getOrder(ctx,p.orderId)).openid}
    if(q) {
      if(!validUser(q))ctx.fail('INVALID_USER','请粘贴本小程序的完整用户 ID')
      return {openid:q}
    }
    if(!recordKey(p.subject) || ctx.role!=='owner')ctx.fail('INVALID_USER','请先查找账号')
    const record=await ctx.read('rights',p.subject)
    if(!record||!validScope(ctx,record))ctx.fail('NO_MEMBER','未找到权益档案')
    // Historical grants sometimes identify a purchase. Never infer an OpenID
    // from a hash, and verify the relationship even for an existing order.
    const paid=(record.grants||[]).find(g=>sourceOf(g)==='paid')
    if(paid) {
      const order=await ctx.read('orders',paid.orderId)
      if(belongs(ctx,order)&&ctx.key(order.openid)===p.subject)return {openid:order.openid}
    }
    return {subject:p.subject,record}
  }

  async function facts(ctx,p,compact=false) {
    const {openid,subject,record}=await userFrom(ctx,p)
    if(!openid)return {id:subject,rights:record,trusted:false,history:[],usage:null,config:null}
    const id=ctx.key(openid),dayKey=ctx.key(openid,day(ctx.now))
    const limited=compact||ctx.role==='support'
    const [rights,identity,history,context]=await Promise.all([
      ctx.read('rights',id),ctx.read('identities',id),
      query(ctx,'orders',{appid:ctx.appid,env:0,openid},limited?1:21,[['createdAt','desc'],['_id','desc']]),
      extras(ctx,{openid,dayKey,id,compact,limited})
    ])
    const {usage,launch,config,campaigns=[]}=context
    if(![rights,identity,usage,launch].every(r=>validScope(ctx,r)))ctx.fail('UNVERIFIED','未能核实账号的应用归属')
    const orders=history.filter(o=>belongs(ctx,o)&&o.openid===openid)
    const trusted=!!(identityOK(ctx,identity)||rights||orders.length||usage||launch?.kind==='owner'||campaigns.length)
    return {id,openid,rights,identity,history:orders,trusted,usage,dayKey,launch,config,campaigns}
  }

  // Use the same product projection as checkout, but without a payment channel:
  // a free staff grant may use any product currently listed on at least one channel.
  function availableCard(ctx,source){
    if(!source || !validScope(ctx,source)||!validScope(ctx,ruleAt(source,ctx.now)))return null
    const catalog=ctx.member.catalog
    const base=catalog.cards.find(c=>c.id===source._id)
    if(!base)return null
    const card=catalog.product(base,source,true,{enabled:false},null,ctx.now)
    if(!card.enabled)return null
    const {id,title,days,duration,rank,version,productId,price,wxEnabled,iosEnabled}=card
    const stamp=ctx.key('grant-card',ctx.appid,ctx.scope,id,version,productId,price,days,title,wxEnabled,iosEnabled)
    return {id,title,days,duration,rank,stamp,version,productId}
  }

  async function upgrades(ctx){
    requireRole(ctx)
    const ids=ctx.member.catalog.cards.map(c=>c.id)
    if(!ids.length)return {items:[]}
    const items=(await query(ctx,'products',{_id:ctx.db.command.in(ids)},ids.length))
      .map(r=>availableCard(ctx,r)).filter(Boolean).sort((a,b)=>a.rank-b.rank||ids.indexOf(a.id)-ids.indexOf(b.id))
      .map(({id,title,days,duration,stamp})=>({id,title,days,duration,stamp}))
    return {items}
  }

  async function selectedCard(ctx,id,stamp,tx){
    const source=ctx.member.catalog.cards.some(c=>c.id===id)?await ctx.read('products',id,tx):null
    const item=availableCard(ctx,source)
    if(!item || item.stamp!==stamp)ctx.fail('CARD_CHANGED','商品已变化或已停售，请返回重新选择')
    return item
  }

  function presentGrant(ctx,g) {
    const source=sourceOf(g)
    return {id:ctx.key('grant',g.orderId,g.tradeId),source,label:sourceNames[source],at:time(g.paidAt),
      startsAt:time(g.startsAt||g.paidAt),days:g.days,orderId:source==='paid'?g.orderId:'',tradeId:source==='paid'&&g.tradeId||''}
  }
  async function detail(ctx,p) {
    const f=await facts(ctx,p)
    ctx.audit({targetId:f.id,summary:'查看会员与权益凭据'})
    if(!f.trusted && !f.rights) return {trusted:false,missing:true,user:mask(f.openid),id:f.id}
    if(ctx.role==='support') {
      // A lookup authorizes a summary, never the user's unrelated purchase or
      // adjustment history. Recheck the matched order before returning it.
      const hit=p.orderId?await getOrder(ctx,p.orderId):null
      if(hit&&hit.openid!==f.openid)ctx.fail('ORDER_UNAVAILABLE','订单归属已变化')
      const v=describe(ctx,f.rights),a=allowance(ctx,f.usage,f.config?.voice||ctx.voice)
      return {limited:true,trusted:true,user:mask(f.openid),title:v.title,tier:v.tier,active:v.active,permanent:v.permanent,
        expiresAt:v.expiresAt,nextTierAt:v.nextTierAt,sourceText:v.sourceText,usage:bonusConfig?{base:a.base,used:a.used,credited:a.credited,
          bonus:a.bonus,remaining:a.remaining,held:a.held,adLimit:a.adLimit,adCount:a.adCount}:null,
        gift:await giftSummary(ctx,f),orders:hit?[orderView(ctx,hit)]:[],grants:[],adjustments:[]}
    }
    const [gift,changes]=await Promise.all([
      giftSummary(ctx,f),
      ctx.role==='owner'?query(ctx,'ledger',{kind:'manual',subject:f.id},50,[['createdAt','desc']]):[]
    ])
    const grants=(f.rights?.grants||[]).map(g=>presentGrant(ctx,g)).sort((a,b)=>b.at-a.at)
    const member=describe(ctx,f.rights)
    const payments=f.history.flatMap(o=>receipts(o).filter(x=>!x.conflict&&x.paidAt).map(x=>x.paidAt))
    if(payments.length){member.lastPaid=Math.max(member.lastPaid,...payments);member.firstPaid=Math.min(member.firstPaid||Infinity,...payments)}
    return {
      ...member,id:f.id,user:mask(f.openid)||maskedRef(f.id),trusted:f.trusted,
      accessProof:identityOK(ctx,f.identity),grants:grants.slice(0,50),moreGrants:grants.length>50,
      orders:f.history.slice(0,20).map(o=>orderView(ctx,o)),moreOrders:f.history.length>20,
      usage:f.openid&&bonusConfig?allowance(ctx,f.usage,f.config?.voice||ctx.voice):null,gift,
      ...details(f),
      adjustments:changes.map(r=>({id:r._id,mode:r.mode,count:r.count,cardTitle:r.cardTitle||'',createdAt:time(r.createdAt),at:time(r.revokedAt),
        note:r.reason||'',revoked:!!r.revokedAt,available:!!(f.trusted&&!r.revokedAt&&(r.mode!=='bonus'||r.day===day(ctx.now)))}))
    }
  }

  async function lookup(ctx,q) {
    if(!validUser(q) || !['owner','support'].includes(ctx.role))return null
    const f=await facts(ctx,{q},true)
    if(!f.trusted)return null
    ctx.audit({targetId:f.id,summary:'查找会员'})
    return {section:'members',id:f.id,title:describe(ctx,f.rights).title,subtitle:mask(q),useOriginal:true}
  }

  const hasPending=o=>o.awaitingTradeIds?.length||o.pendingRefund||o.reviewReason||
    (o.state==='pending' && (o.paymentVerifiedAt||o.paidAt||o.submittedAt))
  async function unresolved(ctx,openid) {
    const list=await query(ctx,'orders',{appid:ctx.appid,openid,env:0,state:'pending'},51,[['createdAt','desc']])
    if(list.length>50 || list.some(hasPending))ctx.fail('UNSETTLED','此账号有待核验的付款，请先核实。原有购买不受影响')
    return list.map(o=>o._id)
  }

  // Exactly one trusted target. Reject stale forms that still submit retired fields.
  const adjustmentFields=new Set(['q','orderId','subject','mode','count','grantId','cardId','cardStamp','version','reason'])
  function draft(ctx,p) {
    const mode=p.mode
    const id=ctx.key('adjust',ctx.actorId,ctx.requestId)
    const count=['permanent','upgrade','revoke'].includes(mode)?0:Number(p.count)
    if(Object.keys(p).some(field=>!adjustmentFields.has(field)) || [p.q,p.orderId,p.subject].filter(Boolean).length!==1 ||
        !['bonus','days','permanent','upgrade','revoke'].includes(mode)||(mode==='bonus'&&!bonusConfig) || !Number.isSafeInteger(count) ||
        (mode==='upgrade'&&p.count!==undefined) ||
        (mode==='days'&&(count<1||count>364)) || (mode==='bonus'&&(count<1||count>100)) ||
        (mode==='revoke'&&!recordKey(p.grantId))) {
      ctx.fail('INVALID_ADJUSTMENT','请核对用户、权益类型和数量')
    }
    return {mode,count,id,orderId:p.orderId||''}
  }
  const grantCode = request=>'A'+request
  function change(ctx,f,d,old) {
    const grants=(f.rights?.grants||[]).slice()
    const {mode,count,id}=d
    const a=allowance(ctx,f.usage,f.config?.voice||ctx.voice)
    let bonus=a.bonus
    if(mode==='revoke') {
      if(!old || old.kind!=='manual'||old.subject!==f.id||old.revokedAt||old.scope!==ctx.scope||old.appid!==ctx.appid) {
        ctx.fail('STALE_GRANT','未找到可撤销的人工记录')
      }
      if(old.mode==='bonus') {
        if(!bonusConfig)ctx.fail('STALE_GRANT','该记录不支持撤销')
        if(old.day!==day(ctx.now)||bonus<old.count||old.count>a.remaining||a.used>old.used)ctx.fail('BONUS_SPENT','额度已消费或已过期，请先核实')
        bonus-=old.count
      } else {
        const i=grants.findIndex(g=>g.orderId===grantCode(old._id) && ['manual','compensation'].includes(g.source))
        if(i<0)ctx.fail('STALE_GRANT','该笔授权已撤销或已变更')
        grants.splice(i,1)
      }
    } else if(mode==='bonus') {
      if(f.rights?.permanent || f.rights?.expiresAt>ctx.now)ctx.fail('UNLIMITED',bonusConfig.message)
      if(!Number.isSafeInteger(bonus+count))ctx.fail('BONUS_CAP','当日额度超出范围')
      bonus+=count
    } else {
      if (f.rights?.permanent)ctx.fail('ALREADY_FOREVER','已经是永久会员')
      grants.push({orderId:grantCode(id),source:d.card?'manual':'compensation',
        ...(d.card?{cardId:d.card.id}:{}),
        paidAt:ctx.now,startsAt:ctx.now,days:count})
    }
    const next={grants,...ctx.member.recalculate(grants,f.rights)}
    return {bonus,next,usageChanged:bonus!==a.bonus}
  }

  const digest=(ctx,rights,usage,d,id,old)=>ctx.key('member-version',id,day(ctx.now),d.mode,d.count,d.card?.stamp,d.orderId,old?._id,old?.revokedAt,
     JSON.stringify([rights?.permanent,rights?.expiresAt,rights?.priorEntitlement,rights?.grants,usage?.bonus,usage?.used,usage?.holds]))

  async function adjust(ctx,p) {
    requireRole(ctx)
    const d=draft(ctx,p)
    const f=await facts(ctx,p)
    if(!f.openid||!f.trusted)ctx.fail('UNVERIFIED','未核实账号，请让用户在本小程序查看用户 ID 后重试')
    if(d.mode==='upgrade'||d.mode==='permanent'){
      // Older administration builds only knew about permanent grants. Require
      // today's catalog check for them too. The final digest pins the same card.
      if(d.mode==='permanent'){
        if(!permanentId)ctx.fail('CARD_CHANGED','请选择已有商品')
        const legacy=availableCard(ctx,await ctx.read('products',permanentId))
        if(!legacy)ctx.fail('CARD_CHANGED','永久卡已停售，请返回重新选择')
        d.card=legacy
      }else d.card=await selectedCard(ctx,p.cardId,p.cardStamp)
      d.count=d.card.days
    }
    const pending=d.card?await unresolved(ctx,f.openid):[]
    if(d.card&&f.history.some(hasPending))ctx.fail('UNSETTLED','该账号还有待核验交易，请先核对')
    const old=d.mode==='revoke'?await ctx.read('ledger',p.grantId):null
    const plan=change(ctx,f,d,old)
    const stamp=digest(ctx,f.rights,f.usage,d,f.id,old)
    if(ctx.action==='members.preview') {
      const before=describe(ctx,f.rights),after=describe(ctx,plan.next)
      const [gift,giftAfter]=await Promise.all([giftSummary(ctx,f),giftSummary(ctx,{...f,rights:plan.next})])
      ctx.audit({targetId:f.id,summary:'预览权益调整'})
      return {version:stamp,user:mask(f.openid),subject:f.id,before,after,bonus:plan.bonus,priorBonus:allowance(ctx,f.usage,f.config?.voice).bonus,
        days:d.count,cardTitle:d.card?.title||'',duration:d.card?.duration||'',
        gift,giftAfter,possibleGiftChange:before.permanent!==after.permanent||gift?.quota!==giftAfter?.quota}
    }
    const memo=reason(ctx,p)
    if(stamp!==p.version)ctx.fail('STALE_MEMBER','会员信息已变化，请重新预览')
    ctx.audit({targetId:f.id,reason:memo,summary:d.card?'人工授权'+d.card.title:({days:'补偿会员天数',bonus:bonusConfig?.label,revoke:'撤销人工记录'})[d.mode]})
    return ctx.atomic(async tx=>{
      const prior=await ctx.read('ledger',d.id,tx)
      if(prior)ctx.fail('DUPLICATE','此操作已完成，请刷新会员记录')
      if(d.card)await selectedCard(ctx,d.card.id,d.card.stamp,tx)
      const rights=await ctx.read('rights',f.id,tx),usage=bonusConfig?await ctx.read('usage',f.dayKey,tx):null
      if(!validScope(ctx,rights)||!validScope(ctx,usage))ctx.fail('UNVERIFIED','账号归属已变化，请重新确认')
      if(d.orderId && (await getOrder(ctx,d.orderId,tx)).openid!==f.openid)ctx.fail('UNVERIFIED','订单归属已变化，请重新确认')
      const previous=old && await ctx.read('ledger',p.grantId,tx)
      if(digest(ctx,rights,usage,d,f.id,previous)!==stamp)ctx.fail('STALE_MEMBER','权益或额度已变化，请重新预览')
      if(!rights&&!usage&&!d.orderId) {
        const identity=await ctx.read('identities',f.id,tx)
        const order=!identityOK(ctx,identity)&&f.history.length?await ctx.read('orders',f.history[0]._id,tx):null
        const proof=f.launch||f.campaigns?.[0]
        const confirmed=!identityOK(ctx,identity)&&!order&&proof&&await recheck(ctx,proof,tx)
        if(!identityOK(ctx,identity)&&!(belongs(ctx,order)&&order.openid===f.openid)&&!confirmed) {
          ctx.fail('UNVERIFIED','账号核验已失效，请重新确认')
        }
      }
      for(const id of pending) {
        const o=await getOrder(ctx,id,tx)
        if(o.openid!==f.openid||hasPending(o))ctx.fail('UNSETTLED','付款进度已变化，请核实后重试')
      }
      const updated=change(ctx,{...f,rights,usage},d,previous)
      if(updated.usageChanged) {
        const {_id,...priorUsage}=usage||{used:0,holds:[]}
        await ctx.ref('usage',f.dayKey,tx).set({data:{...priorUsage,bonus:updated.bonus,purgeAt:new Date(ctx.now+bonusConfig.retention)}})
      } else {
        const {_id,...record}=rights||{}
        await ctx.ref('rights',f.id,tx).set({data:{...record,...updated.next}})
        if(d.mode==='revoke') await afterRevoke(ctx,tx,f.openid,updated.next)
      }
      if(previous) {
        await ctx.ref('ledger',p.grantId,tx).update({data:{revokedAt:ctx.now,revokeReason:memo,revokeActor:ctx.actorId,revokeRequest:ctx.requestId}})
      }
      await ctx.ref('ledger',d.id,tx).set({data:{kind:previous?'revoke':'manual',mode:d.mode,scope:ctx.scope,
        ...(d.card?{cardId:d.card.id,cardTitle:d.card.title,productId:d.card.productId,productVersion:d.card.version}:{}),
        actorId:ctx.actorId,appid:ctx.appid,subject:f.id,createdAt:ctx.now,day:day(ctx.now),used:fee(usage?.used),
        ...(d.orderId?{sourceOrderId:d.orderId}:{}),
        count:d.count,reason:memo,requestId:ctx.requestId,grantId:old?._id||'',beforeExpires:time(rights?.expiresAt),
        afterExpires:time(updated.next.expiresAt),beforePermanent:!!rights?.permanent,afterPermanent:!!updated.next.permanent}})
      rollup.invalidate(ctx)
      return {id:d.id,mode:d.mode,active:updated.next.permanent||updated.next.expiresAt>ctx.now}
    })
  }
  return { list, detail, lookup, describe, memberStats, upgrades, adjust, ruleAt, allowance, totals, build }
}
module.exports={ruleAt,createMemberAdmin}

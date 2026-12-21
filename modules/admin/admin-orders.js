'use strict'
const direct=require('./direct-refunds')
const {progress,candidates,match}=require('../../core/refund-progress')
const { validTradeId, maxTrades } = require('../../core/order-ids')

module.exports = function createAdminOrders(core,copy,accessForOrder,timeReviews) {
  const { belongs, refId, orderNumber, validUser, query, range, requireRole, attempts, isBound, tradeIds,
    attemptKey, receipts, orderView, rawPayments, versionOf, time, reason, money, fee, cards } = core

  const missing = ctx => ctx.fail('ORDER_UNAVAILABLE', '未找到可查看的订单')
  function matchReceipt(o, q, a) {
    if (q === o._id || tradeIds(o).includes(q)) return q === o._id ? '' : q
    const item = rawPayments(o).find(p => p.platformId === q || p.transactionId === q)
    if (item) return item.tradeId
    if (o.refundId === q || o.transactionId === q ||
        (o.protocol !== 2 && o.refunds?.some(r=>r.id===q))) return o.paidTradeId || o._id
    if (a && [a.platformId,a.transactionId,a.channelId,...(a.refunds || []).map(r=>r.id)].includes(q)) return a.tradeId
    return null
  }
  async function exact(ctx, raw) {
    const q = typeof raw === 'string' ? raw.trim() : ''
    if (!refId(q)) return null
    if (orderNumber(q)) {
      const order = await ctx.read('orders', q)
      if (belongs(ctx,order)) return { order, tradeId: '' }
    }
    const refs = await query(ctx, 'transactions', { _id: ctx.db.command.in([
      attemptKey(ctx,q),ctx.key(0,q),ctx.key('transaction',ctx.appid,0,q)
    ]) }, 3)
    for (const b of refs) {
      if (!orderNumber(b.orderId)) continue
      const order = await ctx.read('orders', b.orderId)
      if (!belongs(ctx,order)) continue
      const a = b.kind === 'attempt' ? b : b.tradeId && await ctx.read('transactions', attemptKey(ctx,b.tradeId))
      const tradeId = matchReceipt(order,q,isBound(ctx,order,a) ? a : null)
      if (tradeId !== null && (!b.tradeId || !tradeId || tradeId === b.tradeId)) return { order,tradeId }
    }
    // Some historical charge and refund identifiers only exist on an attempt.
    const cmd = ctx.db.command
    const evidence = await query(ctx,'transactions',cmd.and([{kind:'attempt',appid:ctx.appid,env:0},
      cmd.or([{channelId:q},{transactionId:q},{platformId:q},{'refunds.id':q}])]),3)
    for (const a of evidence) {
      if (!orderNumber(a.orderId)) continue
      const order = await ctx.read('orders',a.orderId)
      if (!belongs(ctx,order) || !isBound(ctx,order,a)) continue
      const t = matchReceipt(order,q,a)
      if (t) return {order,tradeId:t}
    }
    const legacy = await query(ctx,'orders',cmd.and([{appid:ctx.appid,env:0},
      cmd.or([{platformId:q},{refundId:q},{'refunds.id':q},{transactionId:q},{paidTradeId:q}])]),3)
    for (const o of legacy) {
      if (belongs(ctx,o) && matchReceipt(o,q,null)!==null) return {order:o,tradeId:o.paidTradeId || o._id}
    }
    return null
  }

  function filtered(row,p) {
    if (p.card && row.card !== p.card || p.status && row.status !== p.status) return false
    if (p.channel && !row.channels.includes(p.channel)) return false
    if (p.visibility && row.hidden !== (p.visibility === 'hidden')) return false
    if (p.returns === 'yes' && !row.refundAmount || p.returns === 'partial' && !row.partial ||
        p.returns === 'none' && row.refundAmount) return false
    return !p.filter || (p.filter === 'allIssues' ? row.pending : row.anomalies.includes(p.filter))
  }

  // Identifiers are compared as plain strings. Never project the OpenID into
  // the list and never use a partial match against a user's identity.
  function receiptContains(row,q) {
    return [row.platformId,row.transactionId,row.channelId,row.refundId].some(v=>typeof v==='string'&&v.includes(q)) ||
      (Array.isArray(row.refunds)&&row.refunds.some(r=>typeof r?.id==='string'&&r.id.includes(q)))
  }
  function orderHit(o,q) {
    if (!q || o._id.includes(q) || (validUser(q)&&o.openid===q)) return ''
    const trades=tradeIds(o)
    const merchant=trades.find(t=>t.includes(q))
    if (merchant) return merchant
    const charge=rawPayments(o).find(p=>trades.includes(p.tradeId)&&receiptContains(p,q))
    if (charge) return charge.tradeId
    if (receiptContains(o,q)) return trades.includes(o.paidTradeId)?o.paidTradeId:''
    return null
  }
  // Change only the displayed lifecycle. This must run before status filtering,
  // and must not turn a normal pending request into an accounting discrepancy.
  const display=(row,active)=>row.status==='success'&&active.has(row.id)
    ? {...row,status:'refunding',statusText:'退款中'}:row
  const openRefunds=(ctx,orders)=>progress(ctx,orders,()=>ctx.collection('ledger'))
  const empty=()=>({items:[],cursor:null})
  async function single(ctx,match,p,period) {
    if (!match) return empty()
    const {order,tradeId}=match
    if (period && !(order.createdAt>=period.from && order.createdAt<period.to) ||
        p.card && p.card!==order.cardId) return empty()
    const extras=p.channel||p.filter==='allIssues'||p.filter==='review'?await attempts(ctx,[order],true):undefined
    const row=display(orderView(ctx,order,extras),await openRefunds(ctx,[order]))
    if(!filtered(row,p))return empty()
    ctx.audit({targetId:order._id,summary:'精确查单'})
    return {items:[row],id:order._id,tradeId,cursor:null}
  }
  async function list(ctx,p) {
    const q = typeof p.q==='string' ? p.q.trim() : ''
    if ((p.q!=null && typeof p.q!=='string') || (q && !refId(q))) ctx.fail('BAD_QUERY','请输入有效的编号')
    if (ctx.role==='support') {
      if (!q || p.prefix || p.contains || p.cursor) ctx.fail('FORBIDDEN','请使用完整编号查找')
      return single(ctx,await exact(ctx,q),p)
    }
    requireRole(ctx,'finance')
    const period=(p.from!=null||p.to!=null||q)?range(ctx,p,7,q?93:366):null
    // Full merchant and business IDs have a single primary record. A direct
    // read still respects every explicitly selected filter, including time.
    if (q && (orderNumber(q)||validTradeId(q))) {
      const id=orderNumber(q)?q:q.slice(0,-3)
      const order=await ctx.read('orders',id)
      if(!belongs(ctx,order) || id!==q&&!tradeIds(order).includes(q))return empty()
      return single(ctx,{order,tradeId:id===q?'':q},p,p.contains||p.from!=null||p.to!=null?period:null)
    }
    // Old clients send only a complete reference. New clients always pin the
    // order date range, including for partial merchant or refund identifiers.
    if(q && !p.contains && !p.prefix && p.from==null && p.to==null && q.length>=8) {
      const match=await exact(ctx,q)
      if(match)return single(ctx,match,p)
    }
    const cmd=ctx.db.command, filters=[{appid:ctx.appid,env:0}]
    if (p.card) {
      if (typeof p.card!=='string' || !Object.hasOwn(cards,p.card)) ctx.fail('CARD','请选择有效商品')
      filters.push({cardId:p.card})
    }
    if (period) {
      const {from,to}=period
      filters.push({createdAt:cmd.gte(from).and(cmd.lt(to))})
    }
    const items=[]
    let cursor=p.cursor || null
    const binding=ctx.key('order-page',ctx.scope,ctx.actorId,q,period?.from,period?.to,
      p.card,p.status,p.channel,p.visibility,p.returns,p.filter)
    if (cursor?.binding && cursor.binding!==binding) ctx.fail('CURSOR','筛选条件已变化，请重新查找')
    const enrich=p.channel||p.filter==='allIssues'||p.filter==='review'
    // Restrict the secondary lookup to the verified trades of this batch.
    // Common searches (M, dates, order tails) typically require no extra reads.
    let remaining=100
    // Scan at most three pages even when filters are very selective. Resume after
    // the last examined (time, _id) pair, not the last record in the whole batch.
    for (let i=0;i<3;i++) {
      const current=filters.slice()
      if (cursor) {
        if (!time(cursor.at) || !orderNumber(cursor.id)) ctx.fail('CURSOR','请重新刷新订单列表')
        current.push(cmd.or([{createdAt:cmd.lt(cursor.at)},{createdAt:cursor.at,_id:cmd.lt(cursor.id)}]))
      }
      const rows=await query(ctx,'orders',current.length===1?current[0]:cmd.and(current),21,[['createdAt','desc'],['_id','desc']])
      const page=rows.slice(0,20).filter(o=>belongs(ctx,o))
      const hits=[],linked=[]
      for (const order of page) {
        const found=orderHit(order,q)
        if (order.protocol===2 && (found===null||enrich)) {
          const count=tradeIds(order).length
          if(count>remaining)break
          remaining-=count
          linked.push(order)
        }
        hits.push({order,found})
      }
      const [map,active]=await Promise.all([attempts(ctx,linked,!q),openRefunds(ctx,hits.map(h=>h.order))])
      for (const {order,found} of hits) {
        cursor={at:order.createdAt,id:order._id,binding}
        const tradeId=found??tradeIds(order).find(t=>map.has(t)&&receiptContains(map.get(t),q))
        if(tradeId===undefined)continue
        const row=display(orderView(ctx,order,map),active)
        if (filtered(row,p)) items.push({...row,tradeId})
        if (items.length===20) return {items,cursor:rows.length>20 || order!==page[page.length-1] ? cursor : null}
      }
      if(hits.length<page.length)return {items,cursor}
      if (rows.length<=20 || !page.length) return {items,cursor:null}
    }
    return {items,cursor}
  }

  const closeReasons={ expired:'超过付款时限', replaced:copy.replaced, cancelled:'用户主动关闭', not_created:'微信未创建',closed:'微信已关闭' }
  const exits={ cancelled:'已取消', not_started:'未能调起' }
  const reviews = {
    REFUND_AWAITING_CONFIRMATION:'等待确认退款', REFUND_FAILED:'退款未完成', PAYMENT_RECORD_MISSING:'支付记录未补齐',
    RECONCILIATION_REQUIRED:'需对账', PAYMENT_DELIVERY_CONFLICT:'到账存在冲突', PARTIAL_REFUND:'部分退款',
    DELIVERY_STALLED:'发放待确认', MULTIPLE_PAYMENTS:'多笔付款待核对', PAYMENT_DETAILS_MISMATCH:'付款信息与商品不符'
  }
  async function getOrder(ctx,id,tx) {
    if (!orderNumber(id)) return missing(ctx)
    const o=await ctx.read('orders',id,tx)
    if (!belongs(ctx,o)) return missing(ctx)
    return o
  }

  const pendingId = (ctx,id,t)=>ctx.key('refund-case',id,t)
  const taskId = (ctx,id,t)=>ctx.key('last-check',id,t)
  // Current access may come from a different settled order for this item.
  // A read policy cannot change the charge, refund or the original grant.
  if(accessForOrder!==undefined && typeof accessForOrder!=='function')throw Error('INVALID_ACCESS_POLICY')
  function accessView(ctx,order,rights) {
    if(ctx.role==='finance')return null
    if(!accessForOrder) {
      const active=!!rights&&(rights.permanent||rights.expiresAt>ctx.now)
      return {active,permanent:!!rights?.permanent,expiresAt:time(rights?.expiresAt)}
    }
    const state=accessForOrder({order,rights,now:ctx.now})
    if(state===null)return null
    if(!state || typeof state!=='object' || Array.isArray(state) || typeof state.then==='function' ||
        (state.permanent===undefined && state.expiresAt===undefined) ||
        (state.permanent!==undefined && typeof state.permanent!=='boolean') ||
        (state.expiresAt!==undefined && state.expiresAt!==0 && !time(state.expiresAt)))throw Error('INVALID_ACCESS_POLICY')
    const permanent=state.permanent===true,expiresAt=time(state.expiresAt)
    return {active:permanent||expiresAt>ctx.now,permanent,expiresAt}
  }
  async function details(ctx,p) {
    const order=await getOrder(ctx,p.orderId)
    const id=order._id,subject=ctx.key(order.openid), trades=tradeIds(order), cmd=ctx.db.command
    ctx.audit({targetId:id,summary:'查看付款与权益依据'})
    const [map,rights,links,ledger,tasks] = await Promise.all([
      attempts(ctx,[order]),
      ctx.role==='finance' ? null : ctx.read('rights',subject),
      ctx.role==='support'?[]:query(ctx,'transactions',cmd.and([{kind:'intent',action:'replace',appid:ctx.appid,env:0,openid:order.openid},
        cmd.or([{orderId:id},{ sourceId:id }])]),12),
      query(ctx,'ledger',{orderId:id,kind:cmd.in(['refundCase','refundCommand'])},maxTrades*2),
      query(ctx,'tasks',{kind:'check',orderId:id},12,[['createdAt','desc']])
    ])
    const active=match(ctx,candidates(ctx,[order]),ledger)
    const view=display(orderView(ctx,order,map),active), ps=receipts(order,map)
    const gaps=timeReviews && ctx.role!=='support' ? await timeReviews.decorate(ctx,order,ps,map) : null
    const timeline=[]
    const add=(at,label,t='')=>{ if(time(at)) timeline.push({at,label,tradeId:t}) }
    add(order.createdAt,'建立订单')
    add(order.closedAt,'业务单关闭')
    add(order.hiddenAt,'用户隐藏订单')
    add(order.submittedAt,'客户端报告成功',order.submittedTradeId)
    add(order.paymentVerifiedAt,'服务端发现付款依据')
    const details=trades.map(t=>{
      const a=map.get(t)||{}, charge=ps.find(v=>v.tradeId===t)
      const byKind=kind=>ledger.find(r=>r.kind===kind && r.tradeId===t && r.appid===ctx.appid && r.scope===ctx.scope)
      const record=byKind('refundCase'), command=byKind('refundCommand')
      const pending=record?.status==='open' && charge && charge.refundAmount<charge.amount
      const reserved=pending ? Math.max(0,(record.requested+record.before)-charge.refundAmount) : 0
      const task=tasks.find(r=>r.tradeId===t && r.appid===ctx.appid && r.scope===ctx.scope)
      const requested=!!(command?.active || (pending && reserved) || charge?.pendingRefund)
      const proof=charge && !charge.conflict
      const maxRefund=proof && !requested ? Math.max(0,charge.amount-charge.refundAmount) : 0
      add(a.createdAt,'签发付款参数',t)
      add(a.exitAt,exits[a.exitReason] || '退出付款',t)
      add(charge?.paidAt,'微信付款',t)
      add(charge?.startsAt,copy.start,t)
      for (const r of charge?.parts || []) add(r.at,(r.manual?'退款（补录） ':'成功退款 ')+money(r.amount),t)
      add(record?.createdAt,'售后登记',t)
      add(command?.createdAt,'确认微信退款',t)
      add(task?.createdAt,'发起单笔核验',t)
      const hasGrant=rights?.grants?.some(g=>g.orderId===id&&(g.tradeId||order.paidTradeId||id)===t)
      const grant=charge?.refunded?'已全退':charge?.granted
        ? (!rights || !Array.isArray(rights.grants) || hasGrant ? '已发放' : '发放记录待核实')
        : charge?'待开通':a.awaitingSince || a.paidAt ?'凭据待补齐':'未见有效付款'
      return { tradeId:t,...(gaps?{gaps:gaps.get(t)||[]}:{}),attemptAt:time(a.createdAt),exit:exits[a.exitReason]||'',grant,
        ...(ctx.role==='owner'&&!ctx.dev&&task?.actorId===ctx.actorId&&task?.status==='queued'&&task.expiresAt>ctx.now
          ? {checkId:task.requestId,retryAt:task.leaseUntil||0}:{}),
        task:task?.status==='queued'&&task.expiresAt<=ctx.now?'expired':task?.status||'',requested, reserved, maxRefund, recordId:reserved?record.requestId:'',
        claimState:!record?'':record.status==='released'?'已关闭登记':reserved?'待平台结果':'退款已核对',
        payment:charge||null,...direct.refundView(ctx,order,a,t,command,maxRefund,charge),
        channelName:charge?.channelName||'渠道待核实', needsEvidence:!!a.awaitingSince&&!charge?.transactionId,
        receiptNote:charge?.granted?(charge.needsAck?'回执待确认':'无需补回执'):'—',
        aftersale:charge?.channel==='ios'?'用户在 Apple 渠道申请，结果以渠道确认为准。':
          charge?.channel==='wx'?(order.protocol===2?'请按对应的付款记录核对退款进度。':'历史订单请在微信公众平台办理退款。'):
            '原记录缺少渠道，先核实原付款与渠道，再到对应平台办理。'}
    })
    return {...view, days:order.days, productId:order.productId, nextCheckAt:time(order.nextCheckAt), updatedAt:time(order.updatedAt),
      expiresAt:time(order.expiresAt),closeReason:closeReasons[order.closeReason]||'',review:reviews[order.reviewReason]||(order.reviewReason?'待复核':''),
      submitted:!!order.submittedAt,watchUntil:time(order.watchUntil),trades:details,events:timeline.sort((a,b)=>a.at-b.at),
      access:accessView(ctx,order,rights),
      related:ctx.role==='support'?[]:links.map(item=>({id:item.orderId===id?item.sourceId:item.orderId, label:item.orderId===id?'原订单':'换购订单'})).filter(x=>orderNumber(x.id)),
      response:'这笔'+view.title+'订单'+(view.gross?'实收 '+money(view.gross)+(view.refundAmount?'，已退 '+money(view.refundAmount):''):'暂未核实到付款成功记录')+
        '。当前状态为「'+view.statusText+'」。'+(view.partial?copy.partial:'') }
  }

  async function authorizeCopy(ctx,p) {
    const detail=await details(ctx,p)
    let text=detail.id
    if (p.field==='reply') text=detail.response
    else if (p.field==='openid') {
      requireRole(ctx)
      text=(await getOrder(ctx,p.orderId)).openid
    } else if (p.field!=='orderId') {
      const row=detail.trades.find(t=>t.tradeId===p.tradeId)
      const allowed = ['platformId','transactionId','channelId']
      text=row && (p.field==='tradeId'?row.tradeId:allowed.includes(p.field)?row.payment?.[p.field]:'')
      if(!text) return missing(ctx)
    }
    ctx.audit({targetId:p.orderId,summary:'复制售后信息'})
    return {text}
  }

  function protect(ctx,p,o) {
    if (versionOf(ctx,o)!==p.version || !tradeIds(o).includes(p.tradeId)) ctx.fail('STALE_ORDER','订单信息已发生变化，请刷新后再试')
  }
  async function act(ctx,p) {
    requireRole(ctx)
    const optional=ctx.action==='orders.submitRefund' && (p.reason==null || typeof p.reason==='string' && !p.reason.trim())
    const memo=reason(ctx,optional?{reason:'微信退款'}:p),t=p.tradeId,id=p.orderId
    if (!orderNumber(id)||!refId(t)) return missing(ctx)
    ctx.audit({targetId:id,reason:memo,summary:'处理商户单号尾号 '+t.slice(-4)})
    return ctx.atomic(async tx=>{
      const o=await getOrder(ctx,id,tx)
      protect(ctx,p,o)
      const a = o.protocol===2?await ctx.read('transactions',attemptKey(ctx,t),tx):null
      if(o.protocol===2&&!isBound(ctx,o,a)) return missing(ctx)
      if(ctx.action==='orders.check') {
        if(await ctx.read('tasks',ctx.requestId,tx))ctx.fail('CONFLICT','操作编号已使用')
        const last=await ctx.read('ledger',taskId(ctx,id,t),tx)
        const job=last && await ctx.read('tasks',last.requestId,tx)
        if(last && (last.createdAt+60000>ctx.now || job?.status==='queued' && job.expiresAt>ctx.now)) ctx.fail('CHECK_BUSY','此笔已安排核验，请稍后查看')
        const task={kind:'check',orderId:id,tradeId:t,actorId:ctx.actorId,createdAt:ctx.now,expiresAt:ctx.now+3600000,
          status:'queued',requestId:ctx.requestId,reason:memo,appid:ctx.appid,scope:ctx.scope,version:o.version||0}
        await ctx.ref('tasks',ctx.requestId,tx).set({data:task})
        await ctx.ref('ledger',taskId(ctx,id,t),tx).set({data:{kind:'checkLease',orderId:id,createdAt:ctx.now,requestId:ctx.requestId}})
        return {queued:true,id:ctx.requestId}
      }
      if(!['orders.refund','orders.release','orders.submitRefund'].includes(ctx.action))ctx.fail('FORBIDDEN','无法处理此请求')
      const charge=receipts(o,new Map(a?[[t,a]]:[])).find(r=>r.tradeId===t)
      if(!charge||charge.conflict||charge.pendingRefund||charge.refunded||charge.refundAmount>=charge.amount) {
        ctx.fail('NOT_REFUNDABLE','请先核对这笔付款和平台退款进度')
      }
      const key=pendingId(ctx,id,t), last=await ctx.read('ledger',key,tx)
      const active=last?.status==='open' && charge.refundAmount < last.before+last.requested
      if(ctx.action==='orders.release') {
        if(!active||last.requestId!==p.recordId) ctx.fail('STALE_REFUND','请刷新退款登记')
        await ctx.ref('ledger',key,tx).update({data:{status:'released',releasedAt:ctx.now,releaseId:ctx.requestId,releasedBy:ctx.actorId,releaseReason:memo}})
        return {released:true}
      }
      if(active) ctx.fail('ALREADY_RESERVED','已有退款登记，先核对原登记')
      if (!fee(p.amount)||p.amount>charge.amount-charge.refundAmount) ctx.fail('AMOUNT','金额超出当前可登记上限')
      const command=await ctx.read('ledger',direct.pointerId(ctx.key,id,t),tx)
      if(command?.active)ctx.fail('ALREADY_RESERVED','请先查询原退款结果')
      if(ctx.action==='orders.submitRefund')return direct.enqueue(ctx,tx,o,a,p,memo)
      const record={kind:'refundCase',appid:ctx.appid,scope:ctx.scope,orderId:id,tradeId:t,actorId:ctx.actorId,
        createdAt:ctx.now,requestId:ctx.requestId,status:'open',requested:p.amount,before:charge.refundAmount,reason:memo}
      await ctx.ref('ledger',key,tx).set({data:record})
      await ctx.ref('ledger',ctx.key('refund-history',ctx.requestId),tx).set({data:{...record,kind:'refundHistory'}})
      return {registered:true,id:ctx.requestId,amount:p.amount}
    })
  }
  return { exact,list,details,authorizeCopy,act,getOrder }
}

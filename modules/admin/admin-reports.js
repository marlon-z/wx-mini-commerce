'use strict'
const rollup = require('./admin-rollup')

// The same compact, masked statements drive the dashboard, reports and bill
// comparison. A manual booking has its own accounting date. It never supplies
// a platform timestamp or a payment or delivery receipt.
module.exports = function createAdminReports(core,reviews) {
  const { range,day,query,requireRole,time,refId,goodFee,nextToken,tradeIds,attempts,receipts,orderView,belongs,mask,reason,orderNumber }=core
  const inPeriod=(t,p)=>t>=p.from&&t<p.to
  const stats=()=>({gross:0,refunds:0,net:0,charges:0,returns:0})
  const anomalies={payment:'付款待到账',review:'交易待核实',refund:'退款待核实',ack:'发货回执待确认'}
  function increment(bucket,event){
    if(event.kind==='paid'){bucket.gross+=event.amount;bucket.charges++}
    else {bucket.refunds+=event.amount;bucket.returns++}
    bucket.net=bucket.gross-bucket.refunds
  }
  const booked=e=>e.at||e.bookingAt||0
  const sort=(a,b)=>booked(b)-booked(a) || a.id.localeCompare(b.id)
  const fields='_id appid env openid createdAt updatedAt hidden protocol cardId days price productId productVersion activeTradeId tradeIds payments paidCount paidTradeId platformId paidAt transactionId paymentVerifiedAt startsAt refundAmount refundId refundedAt refunds refundDates refundStatus pendingRefund submittedAt needsDeliveryAck awaitingTradeIds reviewReason state nextCheckAt expiresAt closedAt closeReason openTradeIds cancelVerifiedAt partialRefund orderType refundLeftFee'
  function rangeFilter(ctx,period){
    // All time is a separate selection: it is never the sum of date filters.
    const cmd=ctx.db.command
    if(period.lifetime)return {appid:ctx.appid,env:0}
    const between=()=>cmd.gte(period.from).and(cmd.lt(period.to))
    const older={createdAt:cmd.lt(period.to)}
    const missing=cmd.or([{refundAmount:cmd.gt(0)},{state:'refunded'}])
    // Older clients update the refund total and updatedAt but can leave an earlier
    // refundTimesComplete flag in place. Recheck those orders in the same query,
    // including late writes after the period.
    const uncertain=cmd.exists?cmd.or([{refundTimesComplete:false},{refundTimesComplete:cmd.exists(false)},
      {updatedAt:cmd.gte(period.from)},{updatedAt:cmd.exists(false)}]):null
    const legacy=uncertain?cmd.and([older,missing,uncertain]):cmd.and([older,missing])
    const history=reviews?[cmd.and([older,{reviewReason:cmd.in(['PAYMENT_RECORD_MISSING','RECONCILIATION_REQUIRED'])}])]:[]
    if(reviews&&cmd.exists)history.push(cmd.and([older,{state:cmd.in(['refunded','delivered'])},
      cmd.or([{paidAt:cmd.exists(false)},{paidAt:0}])]))
    return cmd.and([{appid:ctx.appid,env:0},cmd.or([...history,{createdAt:between()},{paidAt:between()},
      {'payments.paidAt':between()},{'refundDates.at':between()},{refundedAt:between()},legacy])])
  }
  // A review can book an old order without touching the order's updatedAt.
  // Read only candidate IDs; receipt binding and deduplication still run on
  // the original orders. A full page falls back to the bounded order rollup.
  async function includeReviews(ctx,period,filter,since){
    if(!reviews||period.lifetime)return filter
    const cmd=ctx.db.command
    const between=()=>cmd.gte(period.from).and(cmd.lt(period.to))
    const scope={kind:'timeReview',appid:ctx.appid,scope:ctx.scope}
    const dates=cmd.or([{createdAt:between()},{updatedAt:between()},{at:between()}])
    const where=cmd.and([scope,dates,...(since?[{updatedAt:cmd.gte(since)}]:[])])
    const rows=await query(ctx,'ledger',where,100,[],'orderId')
    if(!rows.length)return filter
    const ids=[...new Set(rows.map(r=>r.orderId).filter(orderNumber))]
    if(!ids.length&&rows.length<100)return filter
    const extra=rows.length===100
      ?cmd.and([{createdAt:cmd.lt(period.to)},cmd.or([{state:'refunded'},{refundAmount:cmd.gt(0)},
        {state:'delivered',paidAt:0},...(cmd.exists?[{state:'delivered',paidAt:cmd.exists(false)}]:[]),
        {reviewReason:cmd.in(['PAYMENT_RECORD_MISSING','RECONCILIATION_REQUIRED'])}])])
      :{_id:cmd.in(ids)}
    return cmd.or([filter,cmd.and([{appid:ctx.appid,env:0},extra])])
  }
  const hashRef=(ctx,field,value)=>value?ctx.key('bill-reference',field,value):''
  function compact(ctx,o,map) {
    const v=orderView(ctx,o,map)
    const ps=receipts(o,map).map(x=>{
      const gaps=reviews?reviews.items(ctx,o,x,map.get(x.tradeId)).filter(g=>g.canHandle):[]
      const charge=gaps.find(g=>g.kind==='paid')
      return {tradeId:x.tradeId,channelName:x.channelName,channel:x.channel,amount:x.amount,
      ...(charge?{gap:charge.key}:{}),
      conflict:x.conflict,paidAt:x.paidAt,transactionId:hashRef(ctx,'transactionId',x.transactionId),
      platformId:hashRef(ctx,'platformId',x.platformId),
      parts:x.parts.map(r=>{
        const g=!r.at&&gaps.find(g=>g.kind==='refund'&&g.id===r.id&&g.amount===r.amount)
        return {id:hashRef(ctx,'refundId',r.id),display:mask(r.id),amount:r.amount,at:r.at,
          ...(g?{gap:g.key,canDate:g.canDate}:{})}
      })}
    })
    const open=reviews?.unresolved(ctx,o)
    return {id:o._id,...(open?{unresolved:open.key,quote:open.amount}:{}),createdAt:v.createdAt,version:o.productVersion||0,attempts:tradeIds(o).length,card:v.card,
      title:v.title,subject:ps.length||open?ctx.key('payer',v.subject):'',anomalies:v.anomalies,ps}
  }
  function financial(ctx,period){
    return {kind:period.lifetime?'lifetime':'finance',
      key:period.lifetime?'all-receipts-v1':period.from+'-'+period.to+(reviews?'-receipt-review-v3':'-refund-v2'),
      label:period.lifetime?'累计收支汇总':'交易日汇总',
      async changes(since) {
        const cmd=ctx.db.command
        const changed=cmd.or([{updatedAt:cmd.gt(since)},{createdAt:cmd.gt(since)},{paidAt:cmd.gt(since)},
          {'payments.paidAt':cmd.gt(since)},{'refundDates.at':cmd.gt(since)}])
        return this.page(null,false,cmd.and([rangeFilter(ctx,period),changed]),since)
      },
      async page(cursor,preview=false,filter=rangeFilter(ctx,period),since) {
        const where=await includeReviews(ctx,period,filter,since)
        const selected=await rollup.page(ctx,'orders',where,cursor,fields)
        let weight=0,stop=0
        for(const o of selected.rows){
          weight+=Math.max(1,o.payments?.length||0)
          if(weight>220&&stop)break
          stop++
        }
        if(preview&&(selected.next||stop<selected.rows.length))return {next:true,items:[],scanned:0}
        const source=selected.rows.slice(0,stop)
        const rows=source.filter(o=>belongs(ctx,o))
        const map=await attempts(ctx,rows,true)
        return {items:rows.map(o=>compact(ctx,o,map)),scanned:source.length,
          next:stop<selected.rows.length?source[stop-1]._id:selected.next}
      },
      daily:period.lifetime?null:function(items) {
        const {gross,refunds,net,payers,byDay,conflicts,unknown,pending}=combine(items,period)
        return {gross,refunds,net,payers,byDay,conflicts,pending,unknownCount:unknown.length}
      }
    }
  }
  function build(ctx,p){
    requireRole(ctx,'finance')
    return rollup.run(ctx,p,financial(ctx,range(ctx,p,7)))
  }
  // Cache only the original receipt facts. Resolve sparse private annotations
  // in batches on read, even when another function instance wrote the review.
  async function reviewed(ctx,items,period) {
    if(!reviews)return combine(items,period)
    const keys=[]
    for(const order of items){
      if(order.unresolved)keys.push(order.unresolved)
      for(const p of order.ps){
        if(p.gap)keys.push(p.gap)
        for(const r of p.parts)if(r.gap)keys.push(r.gap)
      }
    }
    return combine(items,period,await reviews.read(ctx,keys))
  }
  const allTime=Object.freeze({lifetime:true})
  function buildLifetime(ctx,p){
    requireRole(ctx,'finance')
    return rollup.run(ctx,p,financial(ctx,allTime))
  }
  async function lifetime(ctx,p={}) {
    requireRole(ctx,'finance','viewer')
    const options={refresh:p.refresh===true,strict:ctx.role==='owner'&&p.refresh===true&&p.afterReview===true}
    const {items,asOf,scanned,truncated,token}=await rollup.load(ctx,financial(ctx,allTime),options)
    const totals=truncated?null:await reviewed(ctx,items,allTime)
    const valid=totals&&!totals.conflicts
    ctx.audit({summary:'查看累计收支'})
    return {asOf,scanned,truncated,token:token||'',conflicts:totals?.conflicts||0,
      gross:valid?totals.gross:null,refunds:valid?totals.refunds:null,net:valid?totals.net:null,
      undatedReceipts:valid?totals.undatedReceipts:null,undatedRefunds:valid?totals.undatedRefunds:null}
  }
  async function collect(ctx,period,options={}) {
    const result=await rollup.load(ctx,financial(ctx,period),options)
    const report=await reviewed(ctx,result.items,period)
    return {...report,asOf:result.asOf,truncated:result.truncated,scanned:result.scanned,token:result.token||''}
  }
  function summarize(ctx,orders,map,period) {
    return combine(orders.map(o=>compact(ctx,o,map)),period)
  }
  function combine(orders,period,marks) {
    const totals={...stats(),orders:0,attempts:0,converted:0}
    const cumulative=period.lifetime===true
    let undatedReceipts=0,undatedRefunds=0
    function count(kind,amount,at){
      increment(totals,{kind,amount})
      if(!time(at)){
        if(kind==='paid')undatedReceipts+=amount
        else undatedRefunds+=amount
      }
    }
    const payers=new Set(),seen=new Set(),seenTx=new Set(),seenReturns=new Set()
    const events=[],unknown=[],handled=[],pending=Object.keys(anomalies).map(filter=>({filter,count:0,title:anomalies[filter],section:'orders'}))
    const byDay={},byChannel={},byCard={},byMonth={}
    function recordDated(event,view){
      const at=booked(event)
      if(!time(at)||!inPeriod(at,period))return false
      if(event.kind==='paid')payers.add(view.subject)
      events.push(event)
      increment(totals,event)
      const when=day(at)
      for (const [group,label] of [[byDay,when],[byMonth,when.slice(0,7)],[byChannel,event.channelName],
        [byCard,view.title+(view.version?' V'+view.version:' · 原版')]]) {
        if(!group[label])group[label]={label,...stats()}
        increment(group[label],event)
      }
      return true
    }
    let conflicts=0
    for(const o of orders) {
      const view=o
      const inBatch=!cumulative&&inPeriod(o.createdAt,period)
      let converted=false
      // Manual history is eligible only in the absence of any definitive
      // platform outcome. Receiving one removes this key from the projection.
      if(o.unresolved){
        const mark=marks?.get(o.unresolved)
        const decision=mark?.event==='result' && mark.orderId===o.id && mark.tradeId===o.id &&
          mark.amount===o.quote && ['paid','unpaid','refunded'].includes(mark.outcome) &&
          (mark.outcome==='refunded'?goodFee(mark.refundAmount)&&mark.refundAmount>0&&mark.refundAmount<=o.quote:mark.refundAmount===0)
          ?mark:null
        if(cumulative) {
          if(decision&&decision.outcome!=='unpaid')count('paid',o.quote,0)
          if(decision?.outcome==='refunded')count('refund',decision.refundAmount,decision.at)
        }else {
          const row={id:o.unresolved,orderId:o.id,tradeId:o.id,kind:'result',amount:o.quote,at:0,
            title:o.title,version:o.version,channel:'unknown',channelName:'历史交易',outcome:decision?.outcome||'',
            refundAmount:decision?.refundAmount||0,handled:!!decision}
          if(!decision)unknown.push(row)
          else handled.push(row)
          if(decision&&decision.outcome!=='unpaid'){
            const payment={...row,kind:'paid',manual:true,bookingAt:decision.bookingAt,
              id:o.unresolved+'-paid',handled:false,refundId:'',platformId:'',transactionId:'',card:o.card}
            converted=recordDated(payment,o)
            if(decision.outcome==='refunded'){
              recordDated({...payment,id:o.unresolved+'-refund',kind:'refund',amount:decision.refundAmount,
                at:decision.at,bookingAt:decision.at||decision.bookingAt},o)
            }
          }
        }
      }
      if(inBatch){totals.orders++;totals.attempts+=o.attempts}
      if(inBatch)for(const row of pending)if(view.anomalies.includes(row.filter))row.count++
      for(const p of o.ps){
        if(p.conflict || seen.has(p.platformId) || p.transactionId&&seenTx.has(p.transactionId)){conflicts++;continue}
        seen.add(p.platformId)
        if(p.transactionId)seenTx.add(p.transactionId)
        const record=(kind,amount,at,refundId='',display='',gap,canDate=false)=>{
          const mark=!at && gap && marks?.get(gap)
          const manual=!!(canDate && mark?.mode==='date' && mark.at>=p.paidAt)
          if(manual)at=mark.at
          if(cumulative){count(kind,amount,at);return}
          const id=p.platformId+'-'+kind+'-'+refundId
          const event={id,kind,amount,at,refundId,display,orderId:o.id,title:view.title,card:o.card,version:o.version,
            channel:p.channel,channelName:p.channelName,platformId:p.platformId,transactionId:p.transactionId,tradeId:p.tradeId}
          if(manual)event.manual=true
          if(!time(at)){
            if(mark?.mode!=='handled'){unknown.push(event);return}
            if(mark.bookingAt)Object.assign(event,{manual:true,bookingAt:mark.bookingAt})
            handled.push({...event,handled:true,outcome:kind==='paid'?'paid':'refunded'})
          }
          if(recordDated(event,view)&&kind==='paid')converted=true
        }
        record('paid',p.amount,p.paidAt,'','',p.gap)
        for(const part of p.parts) {
          if(part.id&&seenReturns.has(part.id)){conflicts++;continue}
          if(part.id)seenReturns.add(part.id)
          record('refund',part.amount,part.at,part.id,part.display,part.gap,part.canDate)
        }
      }
      if(inBatch&&converted)totals.converted++
    }
    if(cumulative)return {...totals,undatedReceipts,undatedRefunds,conflicts}
    return {...totals,payers:payers.size,events:events.sort(sort),unknown,handled,conflicts,pending,
      conversion:totals.orders?Math.round(1000*totals.converted/totals.orders)/10:null,
      byDay:Object.values(byDay).sort((a,b)=>b.label.localeCompare(a.label)),
      byChannel:Object.values(byChannel),byCard:Object.values(byCard),byMonth:Object.values(byMonth).sort((a,b)=>b.label.localeCompare(a.label))}
  }

  async function summary(ctx,p,memberTotals){
    requireRole(ctx,'finance','viewer','operator')
    const period=range(ctx,p)
    const [transactions,members]=await Promise.all([
      ctx.role==='operator'?null:rollup.load(ctx,financial(ctx,period),{daily:true,strict:p.afterReview===true}),
      ctx.role==='finance'||!memberTotals?null:memberTotals(ctx,period)])
    let finance={},uncertain=false,pending=[],unknownCount=0
    if(transactions&&!transactions.truncated){
      let r=transactions.daily
      if(reviews && r?.unknownCount) {
        const full=await rollup.load(ctx,financial(ctx,period),{strict:true})
        if(full.truncated)return {...members,pending,unknownCount,truncated:true}
        r=await reviewed(ctx,full.items,period)
      }
      if(!r)r=await reviewed(ctx,transactions.items,period)
      if (['finance','owner'].includes(ctx.role)) pending=r.pending||[]
      finance={gross:r.gross,refunds:r.refunds,net:r.net,payers:r.payers}
      unknownCount=r.unknownCount??r.unknown?.length??0
      uncertain=!!r.conflicts
    }
    return {...members,...finance,pending,unknownCount,truncated:!!(transactions?.truncated||members?.truncated||uncertain)}
  }
  // A refund case is a reservation, never an accounting entry. Re-read each
  // order in one batch so failed/partial/successful results reflect the ledger.
  async function reservations(ctx,p={}) {
    requireRole(ctx,'finance')
    const cmd=ctx.db.command
    let where={appid:ctx.appid,scope:ctx.scope,kind:'refundCase',status:'open'}
    const c=p.caseCursor
    if(c){
      if(!time(c.at)||typeof c.id!=='string'||!/^[a-f0-9]{32}$/.test(c.id))ctx.fail('CURSOR','请重新打开退款登记')
      where=cmd.and([where,cmd.or([{createdAt:cmd.lt(c.at)},{createdAt:c.at,_id:cmd.lt(c.id)}])])
    }
    const cases=await query(ctx,'ledger',where,51,[['createdAt','desc'],['_id','desc']])
    if(!cases.length)return {reservations:[],olderCases:false}
    const ids=[...new Set(cases.slice(0,50).map(r=>r.orderId))]
    const orders=await query(ctx,'orders',{_id:ctx.db.command.in(ids),appid:ctx.appid,env:0},ids.length)
    const balances=new Map(orders.filter(r=>belongs(ctx,r)).map(r=>[r._id,receipts(r)]))
    const records=[]
    for(const row of cases.slice(0,50)){
      const paid=balances.get(row.orderId)?.find(x=>x.tradeId===row.tradeId)
      if(!paid||paid.conflict)continue
      const outstanding=Math.max(0,row.before+row.requested-paid.refundAmount)
      if(outstanding)records.push({id:row._id,orderId:row.orderId,tradeId:row.tradeId,createdAt:row.createdAt,outstanding})
    }
    return {reservations:records,olderCases:cases.length>50,caseCursor:cases.length>50?{at:cases[49].createdAt,id:cases[49]._id}:null}
  }

  async function report(ctx,p) {
    requireRole(ctx,'finance')
    const authorized=ctx.action==='finance.export'
    if(authorized&&ctx.role!=='owner'&&ctx.exportAllowed!==true)ctx.fail('FORBIDDEN','没有明细导出权限')
    const period=range(ctx,p,7)
    const {events,unknown,handled,...result}=await collect(ctx,period,{strict:authorized || (ctx.role==='owner' && p.refresh===true && p.afterReview===true),refresh:p.refresh===true})
    if(result.truncated){
      for(const k of ['gross','refunds','net','charges','returns','payers','orders','attempts','converted','conversion'])result[k]=null
    }
    const type=reviews&&p.type==='handled'?'handled':['paid','refund','unknown'].includes(p.type)?p.type:'all'
    const rows=type==='unknown'?unknown:type==='handled'?handled:events.filter(e=>type==='all'||e.kind===type)
    const key=ctx.key('finance',ctx.actorId,period.from,period.to,type)
    ctx.audit({targetId:key,summary:(authorized?'导出脱敏明细':'查看收支明细')+' · '+day(period.from)+' 至 '+day(period.to-1),reason:authorized?reason(ctx,p):''})
    if(authorized && (type==='unknown'||type==='handled'||result.truncated||rows.length>500))ctx.fail('EXPORT_LIMIT','请选择时间明确且不超过 500 条的完整明细')
    const visible=rows.map(({orderId,id,kind,title,channelName,amount,at,bookingAt,tradeId,version,display,manual,handled:done,outcome,refundAmount})=>({
      orderId,id:ctx.key(id),kind,title,channelName,amount,at,version,tradeId,refundId:display,...(kind==='result'?{outcome,refundAmount}:outcome?{outcome}:{}),
      ...(manual?{manual:true}:{}),...(bookingAt?{bookingAt}:{}),...(done?{handled:true}:{})}))
    const page=authorized?{items:visible}:nextToken(ctx,visible,p.cursor,key)
    const follow=p.section==='refunds'&&!authorized&&!p.cursor?await reservations(ctx):{}
    return {...result,...page,...follow,...period,type,unknownCount:unknown.length,handledCount:handled.length,coverage:events.length}
  }

  function statementRef(line) {
    return line.refundId?'refund:'+line.refundId:(line.paid||!line.refund?'charge:':'refund-total:')+
      (line.transactionId||line.platformId||line.tradeId)
  }

  function normalize(ctx,rows) {
    if(!Array.isArray(rows)||!rows.length||rows.length>500)ctx.fail('IMPORT_LIMIT','每次可核对 1 至 500 行账单')
    const seen=new Map()
    for(const line of rows){
      if(!line||typeof line!=='object'||line.currency!=='CNY')ctx.fail('BILL_CURRENCY','仅支持已确认的人民币账单')
      const copy={currency:'CNY'}
      for(const field of ['tradeId','platformId','transactionId','refundId']){
        const v=line[field]||''
        if(v&&!refId(v))ctx.fail('BILL_ID','账单编号无效，请检查原始列')
        copy[field]=v
      }
      if(!copy.tradeId&&!copy.platformId&&!copy.transactionId)ctx.fail('BILL_ID','缺少可核对的交易凭据')
      for(const field of ['paid','refund','fee','settled']){
        const amount=line[field]
        if(amount!=null&&!(['fee','settled'].includes(field)?typeof amount==='number'&&goodFee(Math.abs(amount)):goodFee(amount)))ctx.fail('BILL_AMOUNT','请核对账单金额和单位')
        copy[field]=amount??null
      }
      if(copy.paid==null&&copy.refund==null)ctx.fail('BILL_AMOUNT','至少提供实付或退款金额')
      const key=statementRef(copy)
      if(seen.has(key)&&JSON.stringify(seen.get(key))!==JSON.stringify(copy))ctx.fail('BILL_CONFLICT','相同凭据有不同金额，请核对账单行')
      seen.set(key,copy)
    }
    return [...seen.values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
  }

  function compare(ctx,rows,local,statement=rows) {
    const refs=new Map(),differences=[],used=new Set(),feeStats={fee:0,paid:0,refund:0,settled:0,unsettled:0,unknownFee:0}
    // Source positions are for the current preview only. Sorting or deduping a
    // statement must never produce a second financial record.
    const positions=new Map(),lines=new Map()
    statement.forEach((line,index)=>{
      const ref=statementRef(line)
      if(!positions.has(ref))positions.set(ref,index+1)
    })
    const issues=new Set(),reportedPayments=new Map()
    const issue=(kind,row,desc,orderId='')=>{
      const key=ctx.key('bill',ctx.appid,kind,row.tradeId,row.platformId,row.transactionId,row.refundId,row.amount,row.paid,row.refund)
      if(!issues.has(key)){
        differences.push({key,orderId,desc,ref:row.masked||mask(row.tradeId||row.platformId||row.transactionId),kind})
        if(row.line)lines.set(key,row.line)
        issues.add(key)
      }
    }
    // A booking day cannot be matched as if it were a bank settlement day.
    const dated=local.events.filter(e=>!e.manual||time(e.at))
    for(const event of dated){
      for(const k of ['tradeId','platformId','transactionId','refundId'])if(event[k]){
        const ref=k+':'+event[k]
        if(!refs.has(ref))refs.set(ref,[])
        refs.get(ref).push(event)
      }
    }
    for(const value of rows){
      const row={...value,line:positions.get(statementRef(value)),masked:mask(value.tradeId||value.transactionId||value.platformId)}
      for(const k of ['platformId','transactionId','refundId'])row[k]=hashRef(ctx,k,row[k])
      for(const k of ['refund','fee','settled'])feeStats[k]+=row[k]||0
      const duplicatePayment=id=>{
        const prior=reportedPayments.get(id)
        if(prior!=null&&prior!==row.paid)ctx.fail('BILL_CONFLICT','同一笔收款列出了不同实付金额')
        if(prior!=null)return true
        reportedPayments.set(id,row.paid)
        feeStats.paid+=row.paid
        return false
      }
      if(row.fee==null)feeStats.unknownFee++
      if(row.settled==null)feeStats.unsettled++
      const ref=['tradeId','platformId','transactionId'].find(k=>row[k]&&refs.has(k+':'+row[k]))
      if(!ref){
        if(row.paid)duplicatePayment('unmatched:'+(row.transactionId||row.platformId||row.tradeId))
        issue('missing',row,'平台有记录，本地期间未匹配');continue
      }
      const matches=refs.get(ref+':'+row[ref])
      const event=matches[0],orderId=event.orderId
      // Separate refund lines often carry the original payment amount or 0.
      // They must never consume the same receipt twice. Leave missing local
      // entries unmatched, so a missing payment still creates a discrepancy.
      const repeated=row.paid&&duplicatePayment('matched:'+event.platformId)
      if(['tradeId','platformId','transactionId'].some(k=>row[k]&&event[k]!==row[k])) {
        issue('binding',row,'交易编号之间的关联不一致',orderId);continue
      }
      for(const [kind,key,title] of [['paid','paid','实付'],['refund','refund','退款']]){
        if(!row[key] || kind==='paid'&&repeated)continue
        const lines=matches.filter(e=>e.kind===kind&&(kind==='paid'||!row.refundId||e.refundId===row.refundId))
        const total=lines.reduce((s,e)=>s+e.amount,0)
        if(lines.some(e=>used.has(e.id)))ctx.fail('BILL_DUPLICATE','多行匹配了同一笔收款或退款，请合并后再核对')
        for(const e of lines)used.add(e.id)
        if(total!==row[key])issue(kind,row,title+'相差 '+(Math.abs(total-row[key])/100).toFixed(2)+' 元',orderId)
      }
      if(row.fee!==null&&row.settled!==null&&(repeated?0:row.paid||0)-(row.refund||0)-row.fee!==row.settled){
        issue('fee',row,'手续费、退款与结算金额不平',orderId)
      }
    }
    for(const e of dated)if(!used.has(e.id))issue('local-'+e.kind,e,'本地有'+(e.kind==='paid'?'收款':'退款')+'，平台期间未匹配',e.orderId)
    return {differences,feeStats,lines}
  }
  async function bill(ctx,p) {
    requireRole(ctx,'finance')
    const period=range(ctx,p,1,31)
    const rows=normalize(ctx,p.rows)
    const key=ctx.key('import',ctx.scope,ctx.appid,period.from,period.to,JSON.stringify(rows))
    const [local,last]=await Promise.all([collect(ctx,period,{strict:true}),ctx.read('imports',key)])
    if(local.truncated)ctx.fail('BILL_COVERAGE','请先在同一日期范围完成分批汇总，再导入账单')
    const {differences,feeStats,lines}=compare(ctx,rows,local,p.rows)
    const token=ctx.key(key,JSON.stringify(differences),JSON.stringify(feeStats))
    // Derive discrepancies from the selected statement, never store its contents.
    // An updated local receipt invalidates the preview even for the same CSV.
    const completed=!!last?.completed&&last.token===token
    if(ctx.action==='finance.compare') {
      const start=p.start??0
      if(!Number.isSafeInteger(start)||start<0||start>0&&(start>=differences.length||p.token!==token)){
        ctx.fail('BILL_CHANGED','核对结果已变化，请重新导入账单')
      }
      ctx.audit({targetId:key,summary:'账单核对预览，共 '+differences.length+' 项差异'})
      return {id:key,token,duplicate:!!last,count:rows.length,omitted:p.rows.length-rows.length,
        totals:feeStats,total:differences.length,differences:differences.slice(start,start+100).map(d=>({...d,line:lines.get(d.key)||0})),
        unknown:local.unknown.length+local.handled.filter(x=>x.outcome!=='unpaid').length,
        completed,start,summaryOnly:true}
    }
    const memo=reason(ctx,p)
    if(p.confirmed!==true||p.token!==token)ctx.fail('BILL_CHANGED','核对结果已变化，请重新预览')
    ctx.audit({targetId:key,reason:memo,summary:'已核对账单，共 '+differences.length+' 项差异'})
    return ctx.atomic(async tx=>{
      const old=await ctx.read('imports',key,tx)
      if(old?.completed&&old.token===token)return {duplicate:true,id:key,completed:true}
      if(old?.token!==last?.token)ctx.fail('BILL_STALE','请刷新账单预览')
      await ctx.ref('imports',key,tx).set({data:{token,actorId:ctx.actorId,scope:ctx.scope,appid:ctx.appid,completed:true,
        total:differences.length,totals:feeStats,...period,count:rows.length,createdAt:old?.createdAt||ctx.now,updatedAt:ctx.now}})
      return {id:key,completed:true}
    })
  }
  return {summary,report,summarize,bill,normalize,compare,build,reservations,lifetime,buildLifetime}
}

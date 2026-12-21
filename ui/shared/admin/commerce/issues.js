'use strict'
const {bill,format:{time,money}}=require('../commerce-sdk/index')
const refund=require('./refund')
const isResolution=mode=>mode==='outcome'

// A payment check and a missing statement timestamp are independent. Only
// the original payment service may verify, deliver or reconcile a charge.
function review(order,t) {
  const p=t.payment
  if(p?.conflict)return ['重新查询付款','交易凭据不一致。请按商户单号核对平台原单，暂勿手动发放。']
  if(refund.canQuery(t))return ['','']
  if(refund.pending(t)||t.requested||t.reserved||p?.pendingRefund||order.status==='refunding'&&order.trades.length===1)
    return ['查询退款结果','退款尚未确认。查询只同步平台结果，不会发起退款。']
  if(p?.refunded)return ['','']
  if(!p||t.needsEvidence||!p.transactionId)
    return ['查询微信付款结果',t.needsEvidence||p?'交易单号缺失，需平台确认后才能核实权益。':
      order.status==='verifying'||order.status==='paid'?'付款结果待确认。请先查单，避免用户重复付款。':'']
  if(p.needsAck)return ['核对发货回执','会员已开通，平台回执待确认。核对后按需重发回执。']
  if(!p.granted&&!p.refundAmount&&!order.review)
    return ['核验并补发','已付款，权益待开通。平台凭据核实后才会按原交易补发。']
  return ['核对支付结果',order.review?'请按商户单号核对平台原单，结果以平台凭据为准。':'']
}

const outcomes={paid:'已收款',unpaid:'未收款',refunded:'已退款'}
const canSelect=(g,key)=>Object.keys(outcomes).includes(key)&&Array.isArray(g.allowed)&&g.allowed.includes(key)
const refundFor=g=>g.refundAmount||(g.kind==='refund'?g.amount:0)

function gapView(g) {
  const result=g.kind==='result',label=g.kind==='refund'?'退款':'收款'
  const amountText=money(result?g.chargeAmount:g.amount)
  const canHandle=!g.handled&&!!g.canHandle&&Object.keys(outcomes).some(k=>canSelect(g,k))
  const title=result?'待处理':label+'待处理'
  return {...g,amountText,canHandle,title}
}

function present(order,t) {
  const [checkLabel,checkHint]=review(order,t)
  const records=(t.gaps||[]).map(gapView)
  const gaps=records.filter(g=>!g.handled)
  const decision=records.find(g=>g.handled&&g.kind==='result')
  const resultText=decision?[outcomes[decision.outcome],decision.outcome==='refunded'?money(decision.refundAmount):''].filter(Boolean).join(' · '):''
  const entry=decision||records.find(g=>g.handled&&g.kind==='paid')
  const booked=entry&&entry.outcome!=='unpaid'&&(entry.bookingAt||entry.at)
  // Keep the platform timestamp intact. Older records may carry a verified
  // manual date in at, while new entries have a distinct booking time.
  const bookingTime=booked?time(booked):''
  const parts=t.parts.map(part=>{
    const at=part.manual?part.bookingAt||part.at:part.at
    return {...part,when:at?time(at):''}
  })
  const taskText=!t.checkId&&['completed','done'].includes(t.task)?'':t.taskText
  return {...t,...refund.present(t),parts,checkLabel,checkHint,gaps,taskText,resultText,bookingTime,refundExpanded:false}
}

function gapOf(trade,key,mode) {
  if(!key||!isResolution(mode))return
  return trade?.gaps?.find(g=>g.key===key&&g.canHandle&&!g.handled)
}
function form(trade,gap) {
  const options=Object.entries(outcomes).map(([key,label])=>({key,label,disabled:!canSelect(gap,key)}))
  const outcome=canSelect(gap,gap.outcome)?gap.outcome:''
  const fixedResult=outcome&&options.filter(o=>!o.disabled).length===1?outcomes[outcome]:''
  return {key:gap.key,tradeId:trade.tradeId,receipt:gap.id||'',options,outcome,fixedResult,
    chargeText:money(gap.chargeAmount||trade.payment?.amount||gap.amount),
    refundText:refundFor(gap)?money(refundFor(gap)):''}
}
function resolve(order,v,reason) {
  const trade=order.trades.find(t=>t.tradeId===v.tradeId)
  const gap=gapOf(trade,v.key,v.mode)
  if(!gap)throw Error('记录已变化，请返回刷新')
  const outcome=v.outcome
  if(!canSelect(gap,outcome))throw Error('请选择可用的核对结果')
  const charge=gap.chargeAmount||trade.payment?.amount||gap.amount
  let refundAmount=0
  if(outcome==='refunded'){
    // Always derive a known refund from the selected receipt, never from an
    // editable field or the charge's total across multiple refunds.
    refundAmount=refundFor(gap)||bill.cents(v.amount)
    if(!(refundAmount>0&&refundAmount<=charge))throw Error('退款金额须大于 0，不能超过订单金额')
  }
  if(v.verified!==true)throw Error('请先核实平台凭证并确认')
  // Only the server can assign a booking time. No client-provided date is sent.
  const payload={orderId:order.id,tradeId:trade.tradeId,version:order.version,key:gap.key,
    mode:'outcome',outcome,refundAmount,at:0,confirmed:true,reason}
  const amount=outcome==='unpaid'?0:refundAmount||charge
  const lines=[outcomes[outcome]+' '+money(amount),gap.id||trade.tradeId]
  if(gap.kind==='result'&&outcome==='refunded')lines.push('收款 '+money(charge)+'，净收 '+money(charge-refundAmount))
  lines.push('仅用于对账，不扣款、不发起退款、不改变会员权益。')
  return {payload,prompt:lines.join('\n')}
}
module.exports={present,isResolution,gapOf,form,resolve}

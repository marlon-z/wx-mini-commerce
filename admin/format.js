'use strict'

const DAY=86400000
const money=n=>typeof n==='number'&&Number.isFinite(n)?(n<0?'-¥':'¥')+(Math.abs(n)/100).toFixed(2):'待核对'
const date=n=>n?new Date(n+28800000).toISOString().slice(0,10):''
const time=n=>n?new Date(n+28800000).toISOString().slice(0,16).replace('T',' '):'未记录'
const start=text=>Date.parse(text+'T00:00:00+08:00')
const midnight=n=>start(date(n))
const interval=(from,to,first='00:00',last='23:59')=>({
  from:Date.parse(from+'T'+first+':00+08:00'),to:Date.parse(to+'T'+last+':00+08:00')+60000
})

const receiptTime=row=>row.at||row.bookingAt?time(row.at||row.bookingAt):'时间待核对'
const signedMoney=(n,refund=false)=>Number.isSafeInteger(n)&&n>0?(refund?'-':'+')+money(n):money(n)
const cost=g=>({...g,grossText:signedMoney(g.gross),refundText:signedMoney(g.refunds??g.refundAmount,true),netText:money(g.net)})
function order(o){
  const priceText=o.price>0?money(o.price):'报价待核对'
  const paymentText=o.paidCount?o.paidCount+' 笔付款 · 实收 '+money(o.gross)+(o.refundAmount?' · 已退 '+money(o.refundAmount):''):
    !o.pending&&['closed','expired','unpaid'].includes(o.status)?'未付款':'收款待核实'
  return {...cost(o),priceText,paymentText,at:time(o.createdAt),flags:[o.partial&&'部分退款',o.hidden&&'已隐藏',o.pending&&'待核实'].filter(Boolean).join(' · ')}
}
const tasks={queued:'核验排队中',running:'核验中',completed:'已执行核验',done:'已执行核验',failed:'核验未完成',expired:'请求已过期',cancelled:'请求已取消'}
function orderDetail(o,selected,access={permanent:'永久可用',inactive:'无有效权益'}) {
  return {...order(o),next:time(o.nextCheckAt),updated:time(o.updatedAt),watch:time(o.watchUntil),
    events:o.events.map(e=>({...e,when:time(e.at),suffix:e.tradeId?e.tradeId.slice(-3):''})),
    accessText:!o.access?'':o.access.permanent?access.permanent:o.access.active?'有效至 '+time(o.access.expiresAt):access.inactive,
    trades:o.trades.map((t,index)=>{
      const p=t.payment
      return {...t,focus:selected===t.tradeId,expanded:!!(selected?selected===t.tradeId:!index||p||t.requested),
        amount:p?signedMoney(p.amount):'未确认',refundText:p?signedMoney(p.refundAmount,true):'',issued:time(t.attemptAt),
        taskText:t.checkId?(t.retryAt>Date.now()?'稍后可核对 · '+time(t.retryAt):'待继续核对'):tasks[t.task]||'',reservedText:money(t.reserved),maxText:money(t.maxRefund),
        paid:p&&time(p.paidAt),parts:p?p.parts.map((r,i)=>({...r,key:i,amountText:signedMoney(r.amount,true),when:receiptTime(r)})):[]}
    })}
}

function report(r) {
  return {...cost(r),when:time(r.asOf),reservations:(r.reservations||[]).map(q=>({...q,when:time(q.createdAt),amount:money(q.outstanding)})),byMonth:r.byMonth.map(cost),byDay:r.byDay.map(cost),byCard:r.byCard.map(cost),
    byChannel:r.byChannel.map(cost),items:r.items.map(i=>({...i,when:receiptTime(i),amountText:money(i.amount)}))}
}


const links=Object.freeze({
  orders:Object.freeze(['订单','orders.list']),
  refunds:Object.freeze(['对账','finance.report'])
})
// Always rebuild from the current permission set. No profile data is cached.
function tabs(can,sections=links,include=()=>true) {
  return Object.entries(sections)
    .filter(([id,[,action]])=>include(id) && can(action)===true)
    .map(([key,[title]])=>({key,title}))
}
function orderFilters(cards,productLabel='商品') {
  return {
    card:[productLabel,cards],status:['状态',{unpaid:'待付款',verifying:'正在核验',paid:'开通中',success:'已完成',closed:'已关闭',refunding:'退款中',refunded:'已退款'}],
    channel:['渠道',{wx:'普通支付',ios:'Apple 内购',unknown:'渠道未知'}],visibility:['可见性',{visible:'用户可见',hidden:'已隐藏'}],
    returns:['退款',{yes:'有退款',partial:'部分退款',none:'无退款'}],filter:['待处理',{allIssues:'全部异常',payment:'付款待到账',review:'交易待核实',refund:'退款待核实',ack:'发货回执'}]
  }
}
module.exports={links,tabs,orderFilters,DAY,money,signedMoney,date,time,start,midnight,interval,order,orderDetail,report}

'use strict'
const {format} = require('../commerce-sdk/index')
const issues = require('./issues')
const refund = require('./refund')
const {date,time,money}=format
const order=row=>refund.display(format.order(row))
const {cardNames:cards,itemLabel}=require('../../utils/commerce-options')
const extra=require('./extensions')
const links = {
  ...format.links,products:['商品','products.list'],
  members:['用户与会员','members.detail'],rights:['权益调整','members.adjust'],...extra.links
}
const permanent=require('../application').supportsPermanent !== false
const memberSections=['members','rights',...Object.keys(extra.links)]
const options={
  orders:format.orderFilters(cards,itemLabel),
  members:{
    filter:['会员状态',{active:'有效会员',...(permanent?{permanent:'永久会员'}:{}),term:'定期会员',expiring:'7 天内到期',expired:'已到期',trial:'体验会员',new:'期间新增'}],
    card:[itemLabel,cards],source:['来源',{paid:'购买',...extra.sourceLabels,manual:'人工授权',compensation:'售后补偿',multiple:'多种来源',unknown:'历史不明'}],
    dateField:['期间筛选',{firstPaid:'首次付费',lastPaid:'最近付费',firstAt:'首次权益'}],sort:['排序',{firstPaid:'首次付费倒序',lastPaid:'最近付费倒序'}]
  }
}
function filters(section,values){
  return Object.entries(options[section]||{}).map(([name,[label,entries]])=>{
    const keys=['',...Object.keys(entries)],labels=[label,...Object.values(entries)],index=Math.max(0,keys.indexOf(values[name]))
    return {name,keys,labels,index,label:labels[index]}
  })
}
const sourceNames=options.members.source[1]
function person(m) {
  return {...m,until:m.permanent?'永久':m.expiresAt?time(m.expiresAt)+(m.active?' 到期':' 已到期'):'无有效期限',
    since:time(m.firstAt),last:time(m.lastPaid),next:time(m.nextTierAt)}
}
function people(data) {
  return {...data,supportsPermanent:permanent,when:time(data.asOf),sourceStats:permanent && Object.entries(data.sources||{}).map(([k,v])=>(sourceNames[k]||'历史不明')+' '+v).join(' · ')}
}
function personDetail(m) {
  if(m.missing)return m
  return {...person(m),...(extra.person?extra.person(m,time):{}),
    grants:(m.grants||[]).map(g=>({...g,when:time(g.at),starts:time(g.startsAt)})),
    orders:(m.orders||[]).map(order),adjustments:(m.adjustments||[]).map(r=>({...r,when:time(r.createdAt),
      label:r.mode==='upgrade'?'发放'+r.cardTitle:r.mode==='permanent'?'永久会员':r.mode==='days'?r.count+' 天会员':extra.adjustment?extra.adjustment(r):'权益调整'}))}
}
function product(v) {
  const start=date(v.startsAt),end=v.endsAt?date(v.endsAt-1):''
  return {...v,priceText:money(v.price),priceYuan:(v.price/100).toFixed(2),duration:v.days===1?'24 小时':v.days?v.days+' 天':'永久',
    start,end,effective:date(v.effectiveAt),details:false,
    saleWindow:start&&end?start+' 至 '+end:start?start+' 起':end?'截至 '+end:'长期',
    channels:[v.wxEnabled&&'微信支付',v.iosEnabled&&'苹果内购'].filter(Boolean).join(' · ')||'无渠道'}
}
function catalog(data) {
  return data.items.map(it=>({...product(it),current:product(it.current||it),draft:it.draft&&{...it.draft,value:product(it.draft.value)},
    history:(it.history||[]).map(h=>({...h,when:time(h.updatedAt),value:product(h.value)}))}))
}
function orderDetail(row,selected) {
  const order=format.orderDetail(row,selected,{permanent:'永久会员',inactive:'当前无有效会员'})
  const trades=order.trades.map(trade=>issues.present(order,trade))
  return refund.display({...order,trades,manualResult:trades.some(t=>!!t.resultText)})
}
module.exports={...format,order,orderDetail,links,memberSections,filters,people,person,personDetail,product,catalog}

'use strict'

const {DAY,start,date,midnight}=require('./format')

const periods=[{n:1,title:'今日'},{n:7,title:'近 7 天'},{n:30,title:'近 30 天'},{n:0,title:'自定义'}]
function dates(options={},now=Date.now()) {
  const end=midnight(now)+DAY
  const to=Number(options.to)||end
  const from=Number(options.from)||to-7*DAY
  const days=(to-from)/DAY
  const preset=to===end&&[1,7,30].includes(days)?days:0
  return {from:date(from),to:date(to-1),preset}
}
function select(days,now=Date.now()) {
  const n=Number(days)
  if(![1,7,30].includes(n))return {preset:0}
  const to=midnight(now)+DAY
  return dates({from:to-n*DAY,to},now)
}
function choose(field,value,range) {
  const patch={preset:0,[field]:value}
  if(field==='from'&&value>range.to)patch.to=value
  if(field==='to'&&value<range.from)patch.from=value
  return patch
}
function lookup(raw,allowList,range) {
  const q=raw.trim()
  if(q&&!/^[\w.:-]{1,100}$/.test(q)) throw Error('请输入有效的编号')
  if(!allowList)return {q}
  const {from,to}=range
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to||to-from>93*DAY)throw Error('请选择不超过 93 天的日期区间')
  return {q,from,to,contains:!!q}
}
function period({from,to}) {return {from:start(from),to:start(to)+DAY}}

// Explicit filters still apply to a single exact match on an older function.
function visible(row,p) {
  if (p.card&&row.card!==p.card || p.status&&row.status!==p.status) return false
  if (p.from&&row.createdAt<p.from || p.to&&row.createdAt>=p.to) return false
  if (p.channel&&!(row.channels||[]).includes(p.channel)) return false
  if (p.visibility&&!!row.hidden!==(p.visibility==='hidden')) return false
  if (p.returns==='yes'&&!row.refundAmount || p.returns==='partial'&&!row.partial ||
      p.returns==='none'&&row.refundAmount) return false
  return !p.filter || (p.filter==='allIssues'?row.pending:(row.anomalies||[]).includes(p.filter))
}
function results(r,p) {
  const rows=r.id?r.items.filter(o=>visible(o,p)):r.items
  return rows.map(o=>({...o,tradeId:o.tradeId||(r.id===o.id?r.tradeId:'')||''}))
}
module.exports={periods,dates,select,choose,period,lookup,visible,results}

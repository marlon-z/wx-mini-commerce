'use strict'

const MAX_FILE = 256000
const aliases = {
  tradeId:['商户单号','商户订单号','道具直购商户单号','商户订单','out_trade_no','mch_order_id'],
  transactionId:['微信支付订单号','交易单号','微信交易单号','微信订单号','微信支付交易单号','transaction_id'],
  platformId:['微信内部单号','微信平台单号','平台单号','wx_order_id'],
  refundId:['平台退款单号','退款单号','退款订单号','微信退款单号','refund_id'],
  currency:['币种','货币类型','货币种类','currency','fee_type'],
  paid:['实付金额','用户实付金额','订单实付金额','应结订单金额','实收金额','paid_fee'],
  refund:['退款金额','成功退款金额','应结退款金额','refund_fee'],
  settled:['结算金额','平台结算金额','实际结算金额','settled'],
  fee:['手续费','技术服务费','服务费','service_fee']
}
const labels = {tradeId:'商户单号',transactionId:'交易单号',platformId:'平台单号',refundId:'退款号',currency:'币种',
  paid:'实付',refund:'成功退款',settled:'结算',fee:'手续费'}
const trim = s=>String(s==null?'':s).trim().replace(/^[\x60']/,'').trim()
function table(text) {
  if(typeof text!=='string'||text.length>MAX_FILE||text.includes('\ufffd'))throw Error('请使用 250 KB 内的 UTF-8 账单')
  const separator=text.split(/\r?\n/).some(row=>row.includes('\t')&&!row.includes(','))?'\t':','
  const out=[]
  let row=[],cell='',quoted=false
  text=text.replace(/^\uFEFF/,'')+'\n'
  for(let i=0;i<text.length;i++) {
    const ch=text[i]
    if(ch==='"'){
      if(quoted&&text[i+1]==='"'){cell+='"';i++}
      else quoted=!quoted
    }else if(!quoted&&(ch===separator||ch==='\n')){
      row.push(trim(cell));cell=''
      if(ch==='\n'){if(row.some(Boolean))out.push(row);row=[]}
    }else cell+=ch
  }
  if(quoted)throw Error('账单引号不完整')
  return out
}

function cents(s,unit='元') {
  const num=trim(s).replace(/^[¥￥]/,'').replace(/^-?(\d{1,3}(?:,\d{3})+)(\.\d{1,2})?$/,x=>x.replace(/,/g,''))
  if(num===''||num==='-'||num==='--')return null
  if(!(unit==='分'?/^-?\d+$/:/^-?\d+(\.\d{1,2})?$/).test(num))throw Error('请核对金额格式及单位')
  const absolute=num.replace(/^-/,'').split('.')
  const n=unit==='分'?Number(absolute[0]):Number(absolute[0])*100+Number(((absolute[1]||'')+'00').slice(0,2))
  if(!Number.isSafeInteger(n))throw Error('金额过大')
  return num[0]==='-'?-n:n
}
function parse(text) {
  const grid=table(text)
  const map={}
  let start=-1
  for(let i=0;i<Math.min(12,grid.length);i++){
    const candidate={}
    for(const [field,keys] of Object.entries(aliases)){
      grid[i].forEach((header,j)=>{
        const plain=header.replace(/\s+/g,'').toLowerCase().replace(/[（(][分元][）)]$/,'')
        if(keys.includes(plain)){
          if(candidate[field])throw Error('账单列重复，请保留一列'+labels[field])
          candidate[field]={i:j,header,unit:/[（(]分[）)]$/.test(header)||/_fee$/.test(header)?'分':'元'}
        }
      })
    }
    if((candidate.tradeId||candidate.transactionId||candidate.platformId)&&(candidate.paid||candidate.refund)){
      Object.assign(map,candidate);start=i+1;break
    }
  }
  if(start<0)throw Error('未识别到交易编号和实付或退款金额列')
  const rows=[]
  for(const row of grid.slice(start)){
    if(/^总交易单数|^合计|^汇总/.test(row[0]))break
    const item={currency:'CNY'}
    for(const [field,m] of Object.entries(map)){
      const cell=row[m.i]||''
      if(field==='currency'){
        if(!/^(人民币|CNY|RMB|￥|¥)$/i.test(cell))throw Error('账单含未确认的币种')
      } else if(['paid','refund','settled','fee'].includes(field)){
        const amount=cents(cell,m.unit)
        if(field==='paid'&&amount<0)throw Error('检测到负实付金额，请将退款单列后重试')
        item[field]=field==='refund'&&amount!==null?Math.abs(amount):amount
      }else {
        if(/^[\d.]+e[+-]?\d+$/i.test(cell))throw Error('编号已转为科学计数，请使用原始文件')
        item[field]=cell==='-'?'':cell
      }
    }
    rows.push(item)
  }
  if(!rows.length||rows.length>500)throw Error('请选择 1 至 500 行的账单')
  const mapping=Object.entries(map).map(([key,m])=>labels[key]+' 对应 '+m.header+(['paid','refund','settled','fee'].includes(key)?'（'+m.unit+'）':''))
  return {mapping,rows,assumed:!map.currency}
}
const quote=(value,asId=false)=>{
  const text=String(value==null?'':value).replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,' ')
  const safe=(asId||/^\s*[=+\-@＝＋－＠]/.test(text)?"'":'')+text
  return '"'+safe.replace(/"/g,'""')+'"'
}
function csv(items,format,title='商品') {
  const column = /^[一-龥\w ]{1,32}$/.test(title) ? title : quote(title)
  const lines=['入账时间（北京时间）,类型,业务单号,商户单号,'+column+',渠道,金额（元）,商品版本,入账方式']
  for(const r of items) {
    lines.push([quote(format(r.at||r.bookingAt)),quote(r.kind==='paid'?'收款':'退款'),quote(r.orderId,true),
      quote(r.tradeId,true),quote(r.title),quote(r.channelName),quote((r.amount/100).toFixed(2)),quote(r.version||'原版'),
      quote(r.manual?'手动入账':'自动入账')].join(','))
  }
  return '\uFEFF'+lines.join('\r\n')
}

module.exports = {MAX_FILE, cents, table, parse, csv}

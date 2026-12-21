const fs=require('node:fs')
const root=process.argv[2]
if(!/^\/tmp\/commerce-compile-[A-Za-z0-9]+\/project$/.test(root)||JSON.parse(fs.readFileSync(root+'/project.config.json')).appid!=='touristappid')throw Error('offline only')
const path=root+'/miniprogram/utils/offline.js'
const data=`
const demo=[
  {id:'month',title:'月卡',days:30,price:1200,recommended:true},
  {id:'quarter',title:'季卡',days:90,price:3000},
  {id:'year',title:'年卡',days:365,price:9900}
].map(row=>({...row,description:'自开通时起生效',productId:'preview_'+row.id,version:1,selling:true,enabled:true,wxEnabled:true,iosEnabled:true}))
function read(service,event){
  const r=readBase(service,event)
  const {action}=event
  if(service==='order' && action==='status')return {...r,cards:demo}

  const asOf=Date.now()
  const today=new Date(asOf+28800000).toISOString().slice(0,10)
  const ymd=today.replace(/-/g,'')
  const orders=demo.map((row,i)=>({
    ...row,id:'M'+ymd+'-10'+i+'500-DEMO0'+i,createdAt:asOf-((i+1)*3600000),
    status:i===1?'refunded':'success',statusText:i===1?'已退款':'已完成',
    paidCount:1,gross:row.price,refundAmount:i===1?row.price:0,net:i===1?0:row.price,channels:['wx'],anomalies:[],partial:false}))
  if(service==='order'&& action==='orderHistory')return {...r,orders:orders.map((o,i)=>({
     orderId:o.id,title:o.title,price:o.price,days:o.days,state:i===1?'refunded':'delivered',status:o.status,
     tradeId:o.id+'-01',paidAt:o.createdAt+30000,createdAt:o.createdAt,refundAmount:o.refundAmount,paidCount:1
  }))}
  if(!r.ok||!r.data)return r
  const money={gross:14100,refunds:3000,net:11100,payers:3}
  const members={active:126,newMembers:2,expiring:8,expired:15,total:141,term:126}
  const fixtures={
    'orders.list':{items:orders},
    'products.list':{items:demo},
    'members.list':{...members,items:demo.map((c,i)=>({id:'example'+i,title:c.title+'会员',sourceText:'购买',user:'示例用户 0'+(i+1),active:true,expiresAt:asOf+c.days*86400000,firstAt:asOf-3600000,lastPaid:asOf-3600000}))},
    'studio.overview':{money,members},
    'finance.lifetime':{gross:392800,refunds:12800,net:380000},
    'finance.report':{...money,charges:3,returns:1,orders:3,attempts:3,converted:3,conversion:100,byDay:[{...money,key:today,label:today}],items:[{...orders[1],kind:'refund'},...orders].map((o,i)=>({
      id:'entry'+i,kind:o.kind||'paid',title:o.title,channelName:'普通支付',amount:o.price,tradeId:o.id+'-01',orderId:o.id,at:i?o.createdAt+30000:asOf-350000
    }))},
    'ops.health':{resources:{fetchedAt:asOf,from:today.slice(0,8)+'01',to:today.slice(0,8)+'28',
      used:10800,limit:40000,databaseMB:18.25,storageMB:96.8,reads:3480,writes:292,calls:21468,
      costs:{functions:6500,database:2900,storage:1400}}}
  }
  return {...r,data:{...r.data,...fixtures[action]}}
}
module.exports={read}
`
const base=fs.readFileSync(path,'utf8').replace('function read(','function readBase(').split('module.exports=')[0]
fs.writeFileSync(path,base+data)

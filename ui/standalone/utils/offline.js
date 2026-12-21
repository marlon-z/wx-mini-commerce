'use strict'
// Read-only empty data for the local preview. Nothing is saved, sent or
// represented as a real payment, identity, published version or entitlement.
const permissions=['orders.list','orders.detail','finance.report','finance.lifetime',
  'products.list','members.list','members.detail','staff.list','audit.list','studio.version',
  'studio.overview','studio.search','ops.health']
const error={ok:false,code:'DENIED',message:'请先连接管理服务'}
function read(service,{action,payload={}}){
  const asOf=Date.now()
  if(service==='order'&&action==='status')return {
    cards:[],rights:{active:false},serverNow:asOf,paymentEnv:null,canManage:true,capabilities:{}
  }
  if(service==='order'&&action==='orderHistory')return {orders:[],serverNow:asOf,capabilities:{}}
  if(service!=='admin')return {error:'OFFLINE'}
  if(action!=='profile'&&!permissions.includes(action))return error
  const profile={role:'owner',actorId:'preview-only',name:'离线预览',dev:true,permissions:permissions.slice()}
  const empty={asOf,items:[],cursor:null}
  const today=Math.floor((asOf+28800000)/86400000)*86400000-28800000
  const finance={...empty,gross:0,net:0,refunds:0,undatedReceipts:0,undatedRefunds:0,
    byMonth:[],byDay:[],byChannel:[],byCard:[],reservations:[],unknownCount:0}
  const data={
    'studio.overview':{asOf,from:payload.from||today,to:payload.to||today+86400000,failed:[],
      money:{gross:0,net:0,refunds:0,payers:0},members:{active:0,newMembers:0,expiring:0}},
    'ops.health':{asOf,resources:null,unconfigured:true},
    'finance.report':finance,'finance.lifetime':finance,'members.detail':{missing:true},
    'staff.list':{...empty,principal:'离线预览'},
    'studio.version':{asOf,functions:[],services:[]}
  }
  return {ok:true,profile,data:data[action]||empty}
}
module.exports={read}

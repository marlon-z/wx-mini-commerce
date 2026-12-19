'use strict'
// Read-only empty data for the local preview. Nothing is saved, sent or
// represented as a real payment, identity, published version or entitlement.
const permissions=['orders.list','orders.detail','finance.report','finance.lifetime',
  'products.list','members.list','members.detail','staff.list','audit.list','studio.version']
const error={ok:false,code:'DENIED',message:'请先连接管理服务'}
function read(service,{action}){
  const asOf=Date.now()
  if(service==='order'&&action==='status')return {
    cards:[],rights:{active:false},serverNow:asOf,paymentEnv:null,canManage:true,capabilities:{}
  }
  if(service==='order'&&action==='orderHistory')return {orders:[],serverNow:asOf,capabilities:{}}
  if(service!=='admin')return {error:'OFFLINE'}
  if(action!=='profile'&&!permissions.includes(action))return error
  const profile={role:'owner',actorId:'preview-only',name:'离线预览',dev:true,permissions:permissions.slice()}
  const empty={asOf,items:[],cursor:null}
  const finance={...empty,gross:0,net:0,refunds:0,undatedReceipts:0,undatedRefunds:0,
    byMonth:[],byDay:[],byChannel:[],byCard:[],reservations:[],unknownCount:0}
  const data={
    'finance.report':finance,'finance.lifetime':finance,'members.detail':{missing:true},
    'staff.list':{...empty,principal:'离线预览'},
    'studio.version':{asOf,functions:[],services:[]}
  }
  return {ok:true,profile,data:data[action]||empty}
}
module.exports={read}

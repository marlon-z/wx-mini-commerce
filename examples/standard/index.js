'use strict'
// This process has no real cloud client. The simulated provider never leaves
// this machine, even for session exchange and payment status requests.
const {database}=require('./database')
const {createProvider}=require('../buyout/provider')
const {validTradeId}=require('../../core/order-ids')
const {createCommerce,collectionsFor,cloudbase:{createStore}}=require('../..')

const client={OPENID:'standard-customer',APPID:'local-standard',SOURCE:'wx_client',ENV:'offline'}
const operator={...client,OPENID:'standard-owner'}
const callback={APPID:client.APPID,ENV:client.ENV,SOURCE:'wx_paycallback'}
function options(db=database()){
  const provider=createProvider({appid:client.APPID,openid:client.OPENID,env:0},validTradeId)
  const product={id:'month',title:'月卡',days:30,price:1200,productId:'standard_month'}
  const names=collectionsFor('live')
  const store=createStore(db,names)
  return {provider,db,scope:'live',names,ownerId:store.key(operator.OPENID),envId:client.ENV,appid:client.APPID,
    cards:[product],canSell:()=>true,writable:()=>true,channel:provider.channel,configuration:provider.configuration}
}
function instance(customize={}) {
  const setup={...options(),...customize}
  const {provider,db,cards,names}=setup
  for(const card of cards)db.data.set(names.products,new Map([...(db.data.get(names.products)||[]),[card.id,{...card,enabled:true}]]))
  const app=createCommerce(setup)
  let n=0
  const admin=(action,payload={},requestId='standard-request-'+(++n))=>app.admin({action,payload,requestId},operator)
  const place=async()=>{
    const {cards:[product]}=await app.order({action:'status'},client)
    const order=await app.order({action:'createOrder',cardId:product.id,platform:'android',code:'offline-login',
      expectedEnv:0,orderProtocol:2,numberedTrades:true,productVersion:product.productVersion,
      expectedPrice:product.price,intentId:'standard-payment-'+(++n)},client)
    if(order.error)throw Error(order.error)
    return provider.accept(order)
  }
  return {app,db,client,operator,callback,admin,provider,place}
}
async function run(){
  const {app,client,place,provider,admin}=instance()
  const receipt=await place()
  for(const [label,event] of [['支付',provider.delivery(receipt)],['再次通知',provider.delivery(receipt)],
    ['部分退款',()=>provider.refund(receipt,400)],['全额退款',()=>provider.refund(receipt,receipt.amount)]]){
    const result=await app.payment(typeof event==='function'?event():event,callback)
    if(result.ErrCode!==0)throw Error('PAYMENT_NOT_VERIFIED')
    const {rights}=await app.member({action:'status'},client)
    const report=await admin('finance.lifetime')
    if(!report.ok)throw Error(report.code)
    console.log(label,'会员有效',rights.active,'净额（分）',report.data.net)
  }
}
if(require.main===module)run().catch(e=>{console.error(e.message);process.exitCode=1})
module.exports={instance,options}

'use strict'
const {progress}=require('../../core/refund-progress')

// Attach after the standard Order router has checked the caller and selected
// the page. Public views deliberately omit payment history. Read only the
// paid trades in that page, in one indexed batch, never an arbitrary event ID.
module.exports=function withBuyerRefunds(actions,store,target) {
  if(target.scope!=='live')return actions
  const {db,names,key}=store
  const ctx={db,key,scope:target.scope,appid:target.appid}
  async function pending(ids,openid){
    const {data}=await db.collection(names.orders).where({_id:db.command.in(ids),openid,
      appid:ctx.appid,env:0}).field({_id:true,appid:true,env:true,state:true,protocol:true,price:true,
      tradeIds:true,payments:true}).limit(ids.length).get()
    return progress(ctx,data,()=>db.collection(names.ledger))
  }
  return {...actions,async handle(event,wx){
    const result=await actions.handle(event,wx)
    if(event.orderProtocol!==2||result.error||!wx.OPENID||wx.APPID!==ctx.appid)return result
    if(event.action==='syncOrder'&&(event.submitted===true||event.cancelled===true||event.exitReason!==undefined))return result
    const list=event.action==='orderHistory'?result.orders:
      event.action==='syncOrder'&&result.order?[result.order]:[]
    const paid=(list||[]).filter(v=>v.protocol===2&&v.status==='success'&&v.state==='delivered')
    if(!paid.length)return result
    let active
    try{
      active=await pending(paid.map(v=>v.orderId),wx.OPENID)
    }catch(err){
      if(event.action!=='syncOrder')throw err
      // Preserve the verified sync result. Without a trustworthy display row
      // the client reloads history rather than repeating payment verification.
      const {order,...verified}=result
      return verified
    }
    for(const row of paid){
      const tradeId=active.get(row.orderId)
      if(tradeId)Object.assign(row,{status:'refunding',pendingRefund:true,refundTradeId:tradeId,canHide:false})
    }
    return result
  }}
}

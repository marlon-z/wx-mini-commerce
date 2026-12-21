'use strict'
const {timelinePage}=require('../../utils/timeline')
const {call}=require('../../utils/membership')
const payment=require('../../utils/payment')
const {shareTitle}=require('../../utils/commerce-options')
const toast=title=>wx.showToast({title,icon:'none'})
const time=t=>new Date(t+28800000).toISOString().slice(0,16).replace('T',' ')
const history='/pages/orders/index'

Page(timelinePage({
  ...payment.confirmEvents,
  data:{title:'会员中心',loading:true,cards:[],selected:'',busy:false,canManage:false,
    error:'',hint:'',paymentDialog:null,issue:'',permanent:false,active:false},
  onLoad(){this.sequence=0},
  onShow(){
    this.visible=true
    payment.onCashierReturn(this)
    if(!this.data.busy)return this.refresh()
  },
  onHide(){
    this.visible=false
    this.sequence++
    payment.pauseConfirmation(this)
  },
  onUnload(){
    this.onHide()
    this.unloaded=true
    if(this.stopWaiting)this.stopWaiting()
  },
  async onPullDownRefresh(){
    try{if(!this.data.busy)await this.refresh()}
    finally{wx.stopPullDownRefresh()}
  },
  async refresh(){
    const seq=++this.sequence
    this.catalog=null
    this.setData({loading:true,canManage:false,error:''})
    try{
      const status=await call('status',{includeProducts:true,orderProtocol:2,numberedTrades:true})
      if(!this.visible||seq!==this.sequence)return
      const {active,permanent,expiresAt,canManage}=status
      const cards=status.cards.filter(c=>c.enabled&&c.productId&&Number.isSafeInteger(c.price)&&c.price>0)
        .map(c=>({id:c.id,title:c.title,duration:c.duration,enabled:true,priceLabel:(c.price/100).toFixed(2),
          description:c.description||'',recommended:c.recommended===true}))
      const preferred=cards.find(c=>c.recommended)||cards[0]
      const selected=cards.some(c=>c.id===this.data.selected)?this.data.selected:preferred?.id||''
      const title=permanent?'永久会员':active?'会员已生效':'普通用户'
      const hint=permanent?'长期有效':expiresAt?time(expiresAt)+(active?' 到期':' 已到期'):'暂无有效会员'
      const issue=!status.capabilities?.orderCenterV2?'暂未开放购买':payment.checkoutIssue(status.paymentEnv,status.iosPurchases)
      this.catalog=status
      this.setData({loading:false,active,permanent,canManage:canManage===true,title,hint,cards,selected,description:cards.find(c=>c.id===selected)?.description||'',issue})
    }catch(_){
      if(this.visible&&seq===this.sequence)this.setData({loading:false,error:'暂时无法读取会员信息',cards:[],selected:'',title:'会员中心',hint:'',active:false,permanent:false})
    }
  },
  onSelectCard(e){this.select(e)},
  onOrders(){this.orders()},
  openAdmin(){this.manage()},
  onDevExternal(){},
  onContactError(){toast('暂时无法打开客服')},
  select(e){
    const id=e.currentTarget.dataset.id
    if(!this.data.busy&&this.data.cards.some(c=>c.id===id))this.setData({selected:id,description:this.data.cards.find(c=>c.id===id).description})
  },
  async purchase(){
    const {busy,issue,loading,selected,permanent,devMode}=this.data
    if(!this.visible||!this.catalog||busy||loading||issue||permanent||devMode)return
    const card=this.catalog.cards.find(c=>c.id===selected&&c.enabled)
    if(!card)return
    this.setData({busy:true})
    let ref,feedback=''
    try{
      ref=await payment.startCheckout(this,card,this.catalog)
      if(!ref)return
      const result=await payment.confirmOrder(this,ref,ref,true)
      if(result?.verified!==false&&result?.state==='delivered'){
        feedback='会员权益已到账'
      }else if(result?.verified!==false&&result?.state==='refunded'){
        feedback='本单已退款'
      }else if(this.visible){
        this.openOrders(ref.orderId)
      }
    }catch(e){
      if(this.visible&&ref)this.openOrders(ref.orderId)
      else feedback=payment.paymentMessage(e,'暂时无法完成支付，请查看我的订单')
    }finally{
      if(!this.unloaded)this.setData({busy:false})
      if(this.visible&&(ref||feedback||!this.catalog))await this.refresh()
      if(this.visible&&feedback)toast(feedback)
    }
  },
  openOrders(id){
    wx.navigateTo({url:history+(id?'?orderId='+encodeURIComponent(id):'')})
  },
  orders(){if(!this.data.busy)this.openOrders()},
  manage(){if(!this.data.busy&&this.data.canManage)wx.navigateTo({url:'/admin/index'})},
  async identity(){
    if(this.data.busy||this.data.devMode||this.reading||!this.visible)return
    this.reading=true
    const seq=this.sequence,current=()=>this.visible&&this.sequence===seq
    try{
      const {openid}=await call('identity')
      if(!current())return
      if(!openid)throw Error()
      wx.showModal({title:'用户 ID',content:openid,confirmText:'复制',cancelText:'关闭',
        success:r=>{if(r.confirm&&current())wx.setClipboardData({data:openid,fail:()=>toast('复制失败，请重试')})}})
    }catch(_){if(current())toast('未能读取用户 ID')}
    finally{this.reading=false}
  },
  onShareAppMessage(){return {title:shareTitle,path:'/pages/index/index'}},
  onShareTimeline(){return {title:shareTitle,query:'from=timeline'}}
}))

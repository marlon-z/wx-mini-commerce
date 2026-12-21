const {screen,api,stamp}=require('./page')
const groups={orders:'订单',members:'会员',products:'商品',finance:'财务',studio:'工作台',
  staff:'人员',audit:'操作审计',...require('../application').auditGroups}
const names={list:'查询列表',detail:'查看详情',get:'查看',copy:'复制',check:'核验',checkResult:'交易核验结果',resolve:'收支时间核对',refund:'登记退款',release:'处理',
  submitRefund:'发起退款',refundResult:'退款结果',
  preview:'预览',adjust:'调整',compare:'核对',report:'报表',import:'导入',export:'导出',assign:'授权变更',create:'新建',
  update:'更新',publish:'发布',save:'保存',search:'查找',version:'版本记录',overview:'概览',apply:'恢复领取权益',find:'查领取凭据'}
const states={completed:'已完成',started:'处理中',failed:'失败'}
Page(screen({
  title:'操作审计',permission:'audit.list',
  data:{filters:['全部','处理中','已完成','失败'],filter:0,query:'',keyword:'',items:[],cursor:null,expanded:''},
  select(e) {
    if(this.data.loading)return
    this.setData({filter:Number(e.currentTarget.dataset.i),expanded:'',cursor:null,items:[]})
    this.refresh(true)
  },
  type(e) { this.setData({query:e.detail.value}) },
  run() {
    if(this.data.loading)return
    this.setData({keyword:this.data.query.trim(),expanded:'',cursor:null,items:[]})
    this.refresh(true)
  },
  toggle(e) {
    const id=e.currentTarget.dataset.id
    this.setData({expanded:this.data.expanded===id?'':id})
  },
  next() { return this.task(commit=>this.load(commit,false,null,true),'loading') },
  async load(commit,forced,current,append=false) {
    const {items,filter,keyword,cursor}=this.data
    const status=['','started','completed','failed'][filter]
    const result=await api.call('audit.list',{status,keyword,cursor:append?cursor:null})
    const page=result.items.map(r=>{
      const [category,key]=r.action.split('.')
      return {...r,label:(groups[category]||'系统')+' · '+(names[key]||key||r.action),
        at:stamp(r.createdAt),end:stamp(r.updatedAt),state:states[r.status]||'待核实'}
    })
    commit({items:append?items.concat(page):page,cursor:result.cursor})
  }
}))

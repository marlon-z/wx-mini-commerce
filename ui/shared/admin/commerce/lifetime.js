'use strict'
const api=require('../api')
const {format:{money,time}}=require('../commerce-sdk/index')
const changes=require('./changes')
const read='finance.lifetime',build='finance.lifetimeRollup'
const denied=e=>['DENIED','DISABLED','FORBIDDEN','STALE_SESSION'].includes(e.code)

function present(r) {
  if(r?.conflicts>0)return {notice:'交易凭据有冲突，请先核对原单'}
  if(r?.truncated)return {truncated:true,token:r.token||'',scanned:r.scanned||0,
    canBuild:!!r.token&&api.can(build)}
  if(!r||![r.gross,r.refunds,r.net,r.undatedReceipts,r.undatedRefunds].every(Number.isSafeInteger)||
    r.net!==r.gross-r.refunds||r.undatedReceipts<0||r.undatedRefunds<0||
    r.gross<r.undatedReceipts||r.refunds<r.undatedRefunds)return {notice:'累计收支待核实'}
  return {when:time(r.asOf),gross:money(r.gross),refunds:money(r.refunds),net:money(r.net)}
}

// Date selection does not change all-time amounts. Never persist financial
// figures to storage, or reuse them across pages, actors or a completed review.
function load(page,identity,params,commit,fail) {
  if(!api.can(read)){
    page.totals=null
    return commit({lifetime:null})
  }
  const {refresh=false,afterReview=false}=params
  const version=changes.revision(),last=page.totals
  const age=Date.now()-last?.at
  let job=last
  if(!last||refresh||afterReview||last.identity!==identity||last.version!==version||!(age>=0&&age<60000)){
    job={identity,version,at:Date.now(),data:api.call(read,{refresh,afterReview})}
    page.totals=job
    commit({lifetime:{loading:true}})
  }
  return job.data.then(r=>{
    if(page.totals!==job||!api.can(read))return
    commit({lifetime:present(r)})
  }).catch(e=>{
    if(page.totals!==job)return
    page.totals=null
    if(denied(e))return fail(e)
    commit({lifetime:{notice:'累计收支暂不可用，请刷新重试'}})
  })
}
function loadFinance(page,params,stamp) {
  const active=()=>page.valid(stamp)&&page.data.section==='refunds'&&!page.data.shield
  return load(page,page.actor+'|'+page.data.role,params,patch=>{
    if(active())page.setData(patch)
  },e=>{if(active())page.fail(e)})
}

async function buildLifetime() {
  const {busy,editing,loading,lifetime,section,shield}=this.data
  if(busy||editing||loading||shield||section!=='refunds'||!this.isVisible||
      !lifetime?.truncated||!lifetime.token||!api.can(build))return
  const stamp=this.seq,actor=this.actor
  this.totals=null
  this.stop=false
  this.setData({busy:true,buildingLifetime:true,error:'',progress:lifetime.scanned})
  let {token}=lifetime
  try{
    for(let i=0;i<5&&!this.stop&&this.valid(stamp)&&api.can(build);i++){
      const r=await api.write(build,{token})
      // A saved checkpoint invalidates the dashboard too, even if the user
      // left this page while the request was pending.
      if(i===0)changes.markChanged()
      if(!this.valid(stamp))return
      this.setData({progress:r.scanned})
      token=r.token
      if(r.done||!token)break
    }
    if(this.valid(stamp))await loadFinance(this,{refresh:true},stamp)
  }catch(e){
    if(this.valid(stamp))this.fail(e)
  }finally{
    this.setData({busy:false,buildingLifetime:false})
    if(!this.valid(stamp)&&this.isVisible&&this.actor===actor&&!this.data.shield&&this.data.section==='refunds'){
      await this.load()
    }
  }
}
module.exports={load,loadFinance,buildLifetime}

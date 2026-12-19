'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {createTradeAdmin,createAdminGateway,createAccess,permissionsFor} = require('../modules/admin/index')
const {paymentHistory} = require('../core/payment-history')
const {bill,format,search} = require('../admin/index')

const appid='example',scope='dev',env=0
const orderId='M20260101-010203-ABCD54',tradeId=orderId+'-02'
const now=Date.parse('2026-01-01T10:00:00+08:00')
const key=(...values)=>createHash('sha256').update(values.join(':')).digest('hex').slice(0,32)
const fail=(code,message)=>{throw Object.assign(Error(message),{code})}
const context={appid,scope,key,now,actorId:key('operator'),role:'owner',fail,audit:()=>{}}
const kit=createTradeAdmin({cards:{unlock:{title:'编辑器授权'}}})
const original={_id:orderId,appid,env,openid:'holder_example_1',price:600,productId:'editor',cardId:'unlock',
  paidAt:now,createdAt:now-10000,state:'delivered',days:0,protocol:2,activeTradeId:tradeId,
  tradeIds:[orderId+'-01',tradeId],paidTradeId:tradeId,platformId:'internal',
  payments:[{tradeId,paidAt:now,platformId:'internal',orderType:7,granted:true,refundAmount:100}]}

test('legacy records use one projection without inventing payments for pending checkouts',()=>{
  const legacy={...original,_id:'M'+'a'.repeat(30),protocol:1,payments:undefined,paidTradeId:undefined,
    activeTradeId:undefined,tradeIds:undefined,state:'refunded',refunds:[{id:'r1',amount:600,refundedAt:now+10}]}
  const history=paymentHistory(legacy)
  assert.equal(history.status,'refunded')
  assert.equal(history.refundAmount,600)
  assert.equal(history.charges[0].tradeId,legacy._id)
  const r=kit.core.receipts(legacy)
  assert.equal(r.length,1)
  assert.deepEqual(r[0].parts,[{id:'r1',amount:600,at:now+10}])
  const pending={...legacy,state:'pending',paidAt:0,refunds:undefined,platformId:'issued'}
  assert.equal(kit.core.receipts(pending).length,0)
  const unknown={...legacy,reviewReason:'REFUND_AWAITING_CONFIRMATION'}
  assert.equal(paymentHistory(unknown).status,'refunding')
  assert.equal(kit.core.receipts(unknown)[0].refundAmount,0)
})
test('admin and customer histories agree on multiple attempts, one successful payment and partial refund',()=>{
  const h=paymentHistory(original)
  const row=kit.core.orderView(context,original)
  assert.equal(row.title,'编辑器授权')
  assert.equal(row.paidCount,h.paidCount)
  assert.equal(row.gross,h.paidAmount)
  assert.equal(row.refundAmount,h.refundAmount)
  assert.equal(h.refundAmount,100)
  assert.equal(row.net,500)
  assert.equal(row.partial,true)
  assert.ok(!JSON.stringify(row).includes(original.openid))
  const missingDate=kit.reports.summarize(context,[original],new Map(),{from:now-20000,to:now+100})
  assert.equal(missingDate.gross,600)
  assert.equal(missingDate.refunds,0)
  assert.equal(missingDate.unknown.length,1)
  const evidence=new Map([[tradeId,{orderType:7,refunds:[{id:'r',amount:100,refundedAt:now+1}]}]])
  const summary=kit.reports.summarize(context,[original,original],evidence,{from:now-20000,to:now+100})
  assert.equal(summary.gross,600)
  assert.equal(summary.refunds,100)
  assert.equal(summary.net,500)
  assert.equal(summary.conflicts,1)
  assert.equal(summary.byChannel[0].label,'Apple 内购')
})
test('host-defined product, strict date window, partial reference and role-based visibility',async()=>{
  const list=kit.actions['orders.list']
  const read=async (_,id)=>id===orderId?original:null
  const span={from:now-30000,to:now+100}
  const result=await list.run({...context,read},{q:tradeId,...span,card:'unlock'})
  assert.equal(result.items[0].title,'编辑器授权')
  assert.equal(result.tradeId,tradeId)
  const empty=await list.run({...context,read},{q:tradeId,...span,from:now-100})
  assert.deepEqual(empty.items,[])
  const other=await list.run({...context,read:async()=>({...original,appid:'foreign'})},{q:orderId,...span})
  assert.deepEqual(other.items,[])
  await assert.rejects(async()=>list.run({...context,role:'support'},{q:'0101',contains:true}),{code:'FORBIDDEN'})
  await assert.rejects(async()=>list.run({...context,role:'viewer'},{q:tradeId}),{code:'FORBIDDEN'})
  assert.deepEqual(search.lookup('0101',true,span),{q:'0101',contains:true,...span})
  assert.equal(search.results(result,span)[0].tradeId,tradeId)
  assert.equal(format.order(result.items[0]).netText,'¥5.00')
})
test('statement import matches local payments without storing raw lines',()=>{
  const value=bill.parse('商户单号,实付金额,退款金额\n'+tradeId+',6.00,1.00\n')
  const rows=kit.reports.normalize(context,value.rows)
  const evidence=new Map([[tradeId,{orderType:7,refunds:[{id:'r',amount:100,refundedAt:now+1}]}]])
  const summary=kit.reports.summarize(context,[original],evidence,{from:now-20000,to:now+100})
  assert.deepEqual(kit.reports.compare(context,rows,summary).differences,[])
  assert.equal(bill.cents('6.30'),630)
  assert.match(bill.csv([{...summary.events[0],title:'=unsafe'}],format.time),/"'=unsafe"/)
})
test('access policies expose only registered services and actions and recheck write permissions',async()=>{
  const access=createAccess({services:['order']})
  const record={version:'1.1.1',verifiedAt:now-1,sha256:'e'.repeat(64)}
  const read=async()=>({appid,scope,services:{order:record,admin:record}})
  const info=await access.actions['studio.version'].run({...context,read})
  assert.deepEqual(info.services.map(x=>x.id),['order'])
  const routes=new Map(Object.entries(kit.actions))
  assert.ok(!permissionsFor({role:'finance'},true,routes).permissions.includes('finance.export'))
  assert.ok(!permissionsFor({role:'owner'},false,routes).permissions.includes('orders.check'))
  assert.ok(!routes.has('custom.action'))
  const data=new Map()
  const db={collection:name=>({doc:id=>({id:name+'/'+id,set:async({data:value})=>data.set(name+'/'+id,value)})}),
    runTransaction:fn=>fn(db)}
  let calls=0
  const handle=createAdminGateway({
    target:{scope,dev:true,appid,names:{audit:'dev_audit',operations:'dev_operations'}},
    store:{db,key,read:ref=>data.get(ref.id)}, writable:()=>true,version:'2.3.4',
    runtime:{allowed:wx=>wx.APPID===appid,run:(store,write,fn)=>fn(),staff:async(store,actor,tx)=>tx?null:{role:'owner'}},
    modules:{custom:{actions:{'custom.write':{roles:['owner'],write:true,run:ctx=>ctx.atomic(async()=>{calls++;return {}})}}}}
  })
  const wx={OPENID:'operator',APPID:appid}
  const event={action:'custom.write',payload:{},requestId:'request-12345678'}
  assert.equal((await handle(event,wx)).code,'DENIED')
  assert.equal(calls,0)
  assert.equal((await handle({...event,action:'missing.action'},wx)).code,'DENIED')
  assert.equal((await handle(event,{...wx,APPID:'untrusted'})).code,'DENIED')
  const profile=await handle({...event,action:'profile'},wx)
  assert.deepEqual(profile.profile.permissions,['custom.write'])
  assert.equal(profile.profile.version,'2.3.4')
})

test('a disabled finance and review surface has no callable route and no navigation entry',async()=>{
  const compact=createTradeAdmin({cards:{unlock:{title:'编辑器授权'}},reviewEnabled:false,financeEnabled:false})
  const allowed=permissionsFor({role:'owner'},true,new Map(Object.entries(compact.actions))).permissions
  assert.deepEqual(allowed,['orders.list','orders.detail','orders.copy'])
  const tabs=format.tabs(action=>allowed.includes(action))
  assert.deepEqual(tabs,[{key:'orders',title:'订单'}])
  const extra={archive:['历史','archive.list']}
  assert.deepEqual(format.tabs(action=>action==='archive.list',extra),[{key:'archive',title:'历史'}])
  assert.deepEqual(format.tabs(()=>false),[])
  assert.equal(format.tabs(()=>true).length,2)
  const denied=createAdminGateway({
    target:{scope,dev:true,appid,names:{audit:'dev_audit'}},
    store:{db:{collection:()=>({doc:()=>({set:async()=>{}})})},key},
    runtime:{allowed:()=>true,staff:async()=>({role:'owner'})}, modules:{trade:compact}
  })
  for (const action of ['finance.report','orders.check','orders.refund','archive.list']) {
    const result=await denied({action,requestId:'request-12345678'},{OPENID:'operator',APPID:appid})
    assert.equal(result.code,'DENIED')
  }
})

test('rechecking write mode inside the transaction prevents stale grants',async()=>{
  let writable=true,applied=false
  const db={collection:()=>({doc:()=>({set:async()=>{}})}),runTransaction:fn=>{writable=false;return fn(db)}}
  const serve=createAdminGateway({
    target:{scope,dev:true,appid,names:{audit:'dev_audit',operations:'dev_operations'}},
    store:{db,key,read:async()=>null},writable:()=>writable,
    runtime:{allowed:()=>true,staff:async()=>({role:'owner'}),run:(store,write,fn)=>fn()},
    modules:{host:{actions:{modify:{roles:['owner'],write:true,run:ctx=>ctx.atomic(()=>{applied=true;return {}})}}}}
  })
  const response=await serve({action:'modify',requestId:'request-12345678'},{OPENID:'operator',APPID:appid})
  assert.equal(response.code,'DENIED')
  assert.equal(applied,false)
})

test('time corrections are scoped to one receipt and disappear once the platform date exists',async()=>{
  const trade=createTradeAdmin({cards:{unlock:{title:'单项授权'}},timeReviews:true})
  assert.ok(!kit.actions['finance.resolve'])
  assert.deepEqual(trade.actions['finance.resolve'].roles,['owner'])
  const row={_id:'M'+'e'.repeat(30),env,appid,openid:'holder_example_1',state:'refunded',
    paidAt:now-10000,platformId:'legacy-pay',price:600,refundId:'legacy-refund'}
  const stored=new Map()
  const ctx={...context,atomic:fn=>fn({}),read:async(name,id)=>name==='orders'?row:stored.get(id),
    ref:(name,id)=>{assert.equal(name,'ledger');return {set:async({data})=>stored.set(id,data)}}}
  const {core,reviews}=trade
  const current=()=>core.receipts(row)[0]
  const [gap]=reviews.gaps(ctx,row,current(),true)
  const p={orderId:row._id,tradeId:row._id,version:core.versionOf(ctx,row),key:gap.key,mode:'date',at:now-5000,
    reason:'补录退款时间',confirmed:true}
  const write=param=>trade.actions['finance.resolve'].run(ctx,param)
  await assert.rejects(write({...p,amount:1}))
  await assert.rejects(write({...p,at:now+1}))
  await write(p)
  assert.equal(stored.get(gap.key).at,p.at)
  assert.equal(row.refundedAt,undefined)
  await assert.rejects(write({...p,at:now-4000}))
  row.refundedAt=now-1000
  assert.deepEqual(reviews.gaps(ctx,row,current(),true),[])
  assert.equal(current().parts[0].at,row.refundedAt)
})

test('confirmed refunds reduce lifetime income before review, and cannot be relabelled',async()=>{
  const t=createTradeAdmin({cards:{unlock:{title:'单项授权'}},timeReviews:true})
  const row={_id:'M'+'f'.repeat(30),env,appid,openid:'holder_example_1',state:'refunded',
    createdAt:now-20000,paidAt:now-10000,platformId:'legacy-pay',price:600,refundId:'legacy-refund'}
  const stored=new Map()
  const ctx={...context,atomic:fn=>fn({}),read:async(name,id)=>name==='orders'?row:stored.get(id),
    ref:(name,id)=>{assert.equal(name,'ledger');return {set:async({data})=>stored.set(id,{...data,_id:id})}}}
  const [g]=t.reviews.gaps(ctx,row,t.core.receipts(row)[0],true)
  assert.deepEqual(g.allowed,['refunded'])
  const request={orderId:row._id,tradeId:row._id,version:t.core.versionOf(ctx,row),key:g.key,mode:'outcome',
    outcome:'refunded',refundAmount:600,at:0,confirmed:true,reason:'核对结果'}
  const write=changes=>t.actions['finance.resolve'].run(ctx,{...request,...changes})
  for(const patch of [{outcome:'unpaid',refundAmount:0},{outcome:'paid',refundAmount:0},{refundAmount:599}])
    await assert.rejects(write(patch))
  await write({})
  assert.equal(stored.get(g.key).outcome,'refunded')
  assert.equal(stored.get(g.key).at,0)
  const summary=t.reports.summarize(ctx,[row],new Map(),{from:0,to:now,lifetime:true})
  assert.deepEqual([summary.gross,summary.refunds,summary.net,summary.undatedRefunds],[600,600,0,600])
})

test('only ambiguous single-trade history allows an operator to select a financial outcome',async()=>{
  const t=createTradeAdmin({cards:{unlock:{title:'单项授权'}},timeReviews:true})
  const row={_id:'M'+'d'.repeat(30),env,appid,openid:'holder_example_1',state:'pending',
    price:600,createdAt:now-20000,reviewReason:'PAYMENT_RECORD_MISSING'}
  const g=t.reviews.unresolved(context,row)
  assert.deepEqual(g.allowed,['paid','unpaid','refunded'])
  for(const patch of [{reviewReason:''},{paidAt:now-1},{platformId:'proof'},{protocol:2},{cancelVerifiedAt:now},
    {refundAmount:200},{state:'closed'},{reviewReason:'PAYMENT_DELIVERY_CONFLICT'}])
    assert.ok(!t.reviews.unresolved(context,{...row,...patch}))
})

test('manual booking uses the original ledger timestamp, not an invented platform date',async()=>{
  const trade=createTradeAdmin({cards:{unlock:{title:'单项授权'}},timeReviews:true})
  const row={_id:'M'+'b'.repeat(30),env,appid,openid:'holder_example_1',state:'refunded',
    createdAt:now-60000,paidAt:now-50000,platformId:'proof',price:600,refundId:'refund01'}
  const p=trade.core.receipts(row)[0]
  const [gap]=trade.reviews.gaps(context,row,p,true)
  const mark={_id:gap.key,scope,appid,orderId:row._id,tradeId:p.tradeId,kind:'timeReview',event:'refund',
    amount:600,mode:'handled',at:0,createdAt:now-2000,updatedAt:now-1000}
  const ctx={...context,db:{command:{in:x=>x}},collection:name=>{
    assert.equal(name,'ledger')
    return {where(){return this},limit(){return this},async get(){return {data:[{...mark}]}}}
  }}
  const read=async()=>{
    const [receipt]=trade.core.receipts(row)
    const detail=await trade.reviews.decorate(ctx,row,[receipt],new Map())
    return {part:receipt.parts[0],gap:detail.get(row._id)[0]}
  }
  const r=await read()
  assert.equal(r.part.at,0)
  assert.equal(r.part.bookingAt,now-2000)
  assert.equal(r.part.manual,true)
  assert.equal(r.gap.bookingAt,now-2000)
  assert.equal(row.refundedAt,undefined)
  mark.createdAt=now+1000
  assert.ok(!(await read()).part.bookingAt)
  delete mark.createdAt
  assert.equal((await read()).part.bookingAt,now-1000)
  delete mark.updatedAt
  assert.ok(!(await read()).part.bookingAt)
  mark.createdAt=now-2000
  mark.appid='foreign'
  assert.ok(!(await read()).part.bookingAt)
})

test('manual entries keep the booking date in reports and CSV without impersonating platform bills',()=>{
  const entry={id:'a',kind:'refund',amount:300,at:0,bookingAt:now,manual:true,tradeId,orderId,title:'商品',channelName:'微信'}
  const view=format.report({items:[entry],byDay:[],byMonth:[],byChannel:[],byCard:[]})
  assert.equal(view.items[0].when,format.time(now))
  assert.equal(view.items[0].at,0)
  assert.match(bill.csv([entry],format.time),/2026-01-01 10:00.*手动入账/)
  const local={events:[entry]}
  assert.deepEqual(kit.reports.compare(context,[],local).differences,[])
  const platform=kit.reports.normalize(context,[{tradeId,refund:300,currency:'CNY'}])
  assert.equal(kit.reports.compare(context,platform,local).differences[0].kind,'missing')
  assert.deepEqual(kit.reports.compare(context,platform,{events:[{...entry,at:now,bookingAt:undefined}]}).differences,[])
})

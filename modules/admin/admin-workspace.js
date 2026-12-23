'use strict'
const {runtimeEdition}=require('./edition')

// The split deployment and the all-in-one deployment both expose this same
// in-process interface. No function-to-function RPC or extra profile lookup.
function workspaceSource({trade,members}) {
  const {core,orders,reports}=trade
  async function search(ctx,{q,kind='auto'}) {
    core.requireRole(ctx,'support','finance')
    if(kind!=='members'){
      const match=await orders.exact(ctx,q)
      if(match) {
        const view=core.orderView(ctx,match.order)
        return {section:'orders',id:view.id,title:view.title+' · '+view.statusText,subtitle:view.id,
          tradeId:match.tradeId,useOriginal:!!match.tradeId}
      }
    }
    if(kind!=='orders'&&members)return members.lookup(ctx,q)
    return null
  }
  return {search,summary:(ctx,p)=>reports.summary(ctx,p,members?.totals)}
}

const reservedFields=new Set(['from','to','asOf','failed','partial','unknownCount','money','members','pending','edition'])
const readers=['owner','operator','viewer']
const finance=['gross','refunds','net','payers']
const priorities=['payment','review','refund','ack','mismatch']
const can=(ctx,...roles)=>ctx.role==='owner'||roles.includes(ctx.role)
const numeric=(r,keys)=>Object.fromEntries(keys.map(k=>[k,Number.isSafeInteger(r[k])?r[k]:null]))

function resourceAction() {
  return {roles:[...readers],async run(ctx) {
    if(!readers.includes(ctx.role))ctx.fail('FORBIDDEN','没有此项权限')
    // Never accept an environment or metric selector from the client.
    let resources=null
    try { if(ctx.resources)resources=await ctx.resources(ctx.now) || null }
    catch { /* An unavailable source is distinct from a measured zero. */ }
    return {asOf:ctx.now,resources,...(!ctx.resources?{unconfigured:true}:{})}
  }}
}

// Register trusted host hooks at assembly time only. An application with no
// registered extension never asks for an operations service or its collections.
function workspaceActions({core,access,hasMembers=true,permanent=true,extension}) {
  const cache=new Map()
  const {range,orderNumber,refId,validUser}=core
  const fields=permanent?['active','permanent','newMembers','expiring']:['active','newMembers','expiring']
  const extraFields=extension?.fields||[]
  if(!Array.isArray(extraFields)||extraFields.some(k=>typeof k!=='string'||!/^[a-z][a-zA-Z0-9]{0,39}$/.test(k)||
      reservedFields.has(k)||Object.hasOwn(Object.prototype,k))||extraFields.length&&typeof extension.overview!=='function')
    throw Error('INVALID_WORKSPACE_FIELD')
  const scopes={orders:['owner','finance','support']}
  if(hasMembers)scopes.members=['owner','support']
  for(const [key,roles] of Object.entries(extension?.scopes||{})){
    if(!/^[a-z][a-zA-Z0-9-]{0,39}$/.test(key)||key==='auto'||key==='orders'||key==='members'||
      Object.hasOwn(Object.prototype,key)||!Array.isArray(roles)||!roles.includes('owner')||
      roles.some(r=>!['owner','operator','support','finance'].includes(r))||typeof extension.lookup!=='function')
      throw Error('INVALID_SEARCH_SCOPE')
    scopes[key]=[...roles]
  }
  const extraScopes=Object.keys(extension?.scopes||{})
  const searchRoles=[...new Set(Object.values(scopes).flat())]
  async function overview(ctx,p={}) {
    access.guard(ctx,'operator','finance','support','viewer')
    const {from,to}=range(ctx,p)
    const key=ctx.key('overview',ctx.scope,ctx.appid,ctx.actorId,ctx.role,from,to)
    const cached=cache.get(key)
    const afterReview=ctx.role==='owner'&&p.refresh===true&&p.afterReview===true
    if(!afterReview&&cached&&cached.asOf<=ctx.now&&ctx.now-cached.asOf<(p.refresh===true?10000:60000))return cached
    const failed=[]
    async function load(name,active,fetch){
      if(!active)return null
      try {
        const data=await fetch()
        if(data)return data
      } catch { /* Keep other panels available and redact backend errors. */ }
      failed.push(name)
      return null
    }
    const [summary,extra]=await Promise.all([
      load('交易与会员',can(ctx,'finance','viewer')||hasMembers&&ctx.role==='operator',
        ()=>ctx.service('commerce').summary(ctx,{from,to,...(afterReview?{afterReview:true}:{})})),
      load('运营',extension?.overview&&can(ctx,'operator','viewer'),()=>extension.overview(ctx))
    ])
    const result={from,to,asOf:ctx.now,failed,partial:!!(summary?.truncated||extra?.partial),
      unknownCount:can(ctx,'finance','viewer')?summary?.unknownCount||0:0,
      money:summary&&can(ctx,'viewer','finance')?numeric(summary,finance):null,
      members:hasMembers&&summary&&can(ctx,'viewer','operator')?numeric(summary,fields):null,
      pending:[]}
    if(summary&&can(ctx,'finance')&&Array.isArray(summary.pending)){
      result.pending=summary.pending.filter(a=>priorities.includes(a.filter)&&Number.isSafeInteger(a.count))
        .map(a=>({title:access.clean(a.title,30),count:a.count,filter:a.filter,section:'orders'}))
        .sort((a,b)=>priorities.indexOf(a.filter)-priorities.indexOf(b.filter))
    }
    // Only fields explicitly owned by the application leave the server.
    if(extra)for(const field of extraFields){
      if(Object.hasOwn(extra,field))result[field]=extra[field]
    }
    if(!failed.length){
      if(cache.size>=48)cache.delete(cache.keys().next().value)
      cache.set(key,result)
    }
    return result
  }

  async function search(ctx,p={}){
    access.guard(ctx,...searchRoles)
    const q=typeof p.q==='string'?p.q.trim():''
    const kind=p.kind||'auto'
    if(!refId(q))ctx.fail('BAD_QUERY','请核对完整编号，保留原有大小写')
    const allowed=k=>(kind==='auto'||kind===k)&&Object.hasOwn(scopes,k)&&scopes[k].includes(ctx.role)
    if(typeof kind!=='string'||kind!=='auto'&&!allowed(kind))ctx.fail('FORBIDDEN','查找类型不可用')
    ctx.audit({targetId:ctx.key('search',q),summary:'工作台查找 · '+kind})
    const tasks=[]
    if(allowed('orders')&&p.skipOrders!==true)tasks.push(ctx.service('commerce').search(ctx,{q,kind:'orders'}))
    if(allowed('members')&&validUser(q))tasks.push(ctx.service('commerce').search(ctx,{q,kind:'members'}))
    const optional=extraScopes.filter(allowed)
    // 'auto' is valid only if this role may query every registered scope.
    if(optional.length>1&&optional.length===extraScopes.length){
      tasks.push(extension.lookup(ctx,{q,kind:'auto'}))
    }else{
      for(const scope of optional)tasks.push(extension.lookup(ctx,{q,kind:scope}))
    }
    const seen=new Set(),items=[]
    for(const r of await Promise.all(tasks)){
      if(!r||!allowed(r.section)||!refId(r.id)||seen.has(r.section+':'+r.id))continue
      if(r.section==='orders'&&!orderNumber(r.id)||r.section==='members'&&!access.validId(r.id))continue
      seen.add(r.section+':'+r.id)
      const display=value=>typeof value==='string'&&orderNumber(value)?value:access.clean(value,90)
      items.push({section:r.section,id:r.id,title:display(r.title),subtitle:display(r.subtitle),
        tradeId:r.section==='orders'&&refId(r.tradeId)?r.tradeId:'',
        useOriginal:r.section==='members'&&r.useOriginal===true})
    }
    return {items,truncated:false}
  }
  return {
    'studio.overview':{roles:['owner','operator','finance','support','viewer'],async run(ctx,p){
      const summary=await overview(ctx,p)
      // The same actor may use several installed clients in this cache window.
      if(!p?.kitVersion)return summary
      return {...summary,edition:runtimeEdition(ctx.commerce,p.kitVersion)}
    }},
    'studio.search':{roles:searchRoles,run:search}
  }
}

module.exports={workspaceActions,workspaceSource,resourceAction}

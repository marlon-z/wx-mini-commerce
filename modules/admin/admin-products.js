'use strict'
// Prices and SKU histories are immutable for previous orders. A host may
// restrict terms further during coexistence with older clients.
module.exports = function createProductAdmin({core,ruleAt,lockTerms=()=>false}) {
  const {time,cards,fee,query,requireRole,reason}=core
  const cardIds=Object.keys(cards)
  const plain=value=>typeof value==='string'?value.trim():''
  const inRange=(n,a,b)=>Number.isSafeInteger(n)&&n>=a&&n<=b
  const stale=ctx=>ctx.fail('STALE_RULE','配置已变化，请刷新后重新确认')
  const strip=row=>{const {_id,...data}=row||{};return data}
  const stamp=(ctx,row)=>ctx.key('card',JSON.stringify([row.version,row.productId,row.price,row.enabled,row.wxEnabled,row.iosEnabled,row.startsAt,row.endsAt,row.effectiveAt]))
  const versionId=(ctx,id,v)=>ctx.key('catalog-history',id,v)
  function protectTerms(ctx,id,stored,value) {
    // Older clients read the top-level SKU immediately. Recheck inside the
    // publishing transaction, including for drafts created before coexistence.
    if(!lockTerms(ctx))return
    if(stored.price!==cards[id].price || value.price!==stored.price || value.productId!==stored.productId ||
       value.wxEnabled!==(stored.wxEnabled!==false) || value.iosEnabled!==(stored.iosEnabled!==false) ||
       value.startsAt || value.endsAt || value.effectiveAt>ctx.now || stored.effectiveAt>ctx.now) {
      ctx.fail('PRODUCT_LOCKED','旧版仍在使用，暂不能更改道具、价格、渠道或销售时间。请重新编辑草稿。')
    }
  }
  function card(id,row={},ordinal=cardIds.indexOf(id)) {
    const model=cards[id]
    return {id,title:plain(row.title)||model.title,description:plain(row.description),
      days:model.days,price:fee(row.price)||model.price,version:fee(row.version),
      rank:inRange(row.rank,0,99)?row.rank:ordinal+1,recommended:!!row.recommended,
      productId:plain(row.productId),enabled:!!row.enabled,wxEnabled:row.wxEnabled!==false,
      iosEnabled:row.iosEnabled!==false,verified:!!row.verified,
      startsAt:time(row.startsAt),endsAt:time(row.endsAt),effectiveAt:time(row.effectiveAt)}
  }
  function normalize(ctx,id,p) {
    const v=card(id,p)
    if(cards[id].productId!==undefined&&cards[id].productId!==v.productId)ctx.fail('PRODUCT_LOCKED','该商品已绑定道具编号')
    if(!plain(p.title)||v.title.length>14||v.description.length>60||/[\x00-\x1f]/.test(v.title+v.description)) {
      ctx.fail('TITLE','标题需 1 至 14 字，说明不超过 60 字')
    }
    if(!inRange(p.price,1,1000000)||!inRange(p.rank,0,99)||p.days!==cards[id].days||
      !['enabled','recommended','wxEnabled','iosEnabled'].every(k=>typeof p[k]==='boolean')||
      !/^[\w.-]{1,64}$/.test(v.productId))ctx.fail('PRODUCT','请核对价格、固定时长、排序、销售渠道和道具编号')
    if(p.enabled&&!p.wxEnabled&&!p.iosEnabled)ctx.fail('CHANNEL','允许销售时至少选择一个渠道')
    if([p.startsAt,p.endsAt,p.effectiveAt].some(t=>t!==0&&!time(t)) ||
       v.endsAt && v.endsAt<=Math.max(v.startsAt,v.effectiveAt,p.enabled?ctx.now:0))ctx.fail('DATES','请核对生效时间与销售期')
    return {...v,verified:false,version:0}
  }

  async function products(ctx){
    requireRole(ctx,'operator','finance')
    if(!cardIds.length)return {items:[]}
    const [rows,drafts,history]=await Promise.all([
      query(ctx,'products',{_id:ctx.db.command.in(cardIds)},cardIds.length),
      ctx.role==='finance'?[]:query(ctx,'configs',{kind:'product-draft'},cardIds.length),
      query(ctx,'configs',{kind:'product-history'},24,[['updatedAt','desc']])
    ])
    return {items:cardIds.map(id=>{
      const row=rows.find(r=>r._id===id)||{}
      const v=card(id,row)
      const current=card(id,ruleAt(row,ctx.now))
      const draft=drafts.find(d=>d.cardId===id)
      const selling=current.enabled&&current.productId&&current.startsAt<=ctx.now&&(!current.endsAt||current.endsAt>ctx.now)
      return {...v,current,stamp:stamp(ctx,v),selling:!!selling,lockTerms:lockTerms(ctx),
        draft:draft&&{value:card(id,draft.value),revision:draft.revision,stamp:draft.stamp,updatedAt:draft.updatedAt}||null,
        history:history.filter(h=>h.cardId===id).map(h=>({version:h.version,updatedAt:h.updatedAt,value:card(id,h.value),reason:h.reason}))}
    }).sort((a,b)=>a.current.rank-b.current.rank)}
  }

  async function productChange(ctx,p) {
    const publish=ctx.action==='products.publish'
    requireRole(ctx,...(publish?[]:['operator']))
    const id=p.id
    if(!cardIds.includes(id))ctx.fail('CARD','请选择已有会员卡')
    const memo=publish?reason(ctx,p):''
    const draftId=ctx.key('product-draft',id)
    ctx.audit({targetId:id,reason:memo,summary:publish?'发布商品版本':'更新商品草稿'})
    return ctx.atomic(async tx=>{
      const stored=await ctx.read('products',id,tx)||{}
      const d=await ctx.read('configs',draftId,tx)
      const current=card(id,stored),token=stamp(ctx,current)
      if(token!==p.stamp || (d?.revision||0)!==p.revision) stale(ctx)
      if(!publish) {
        const value=normalize(ctx,id,p.value||{})
        protectTerms(ctx,id,stored,value)
        const revision=p.revision+1
        await ctx.ref('configs',draftId,tx).set({data:{kind:'product-draft',cardId:id,stamp:token,value,revision,
          updatedAt:ctx.now,updatedBy:ctx.actorId}})
        return {id,revision}
      }
      if(!d || token!==d.stamp)stale(ctx)
      const v=normalize(ctx,id,d.value)
      protectTerms(ctx,id,stored,v)
      const active=card(id,ruleAt(stored,ctx.now))
      if(v.enabled&&(!p.verified || p.verified!==true || p.productId!==v.productId||p.price!==v.price)) {
        ctx.fail('UNVERIFIED_PRODUCT','请逐项核实平台道具、金额、时长及所选渠道，再确认发布')
      }
      const cfg=strip(await ctx.read('configs','runtime',tx))
      // Each channel SKU has immutable price/term binding, including old versions.
      // Never erase an old SKU when changing the sales window.
      const binding=await ctx.read('configs',ctx.key('product-binding',v.productId),tx)
      const valid=r=>r.productId!==v.productId || (r.price===v.price&&r.days===v.days)
      if(!valid(active)||!valid(current)||(binding&&(binding.cardId!==id||!valid(binding)))) {
        ctx.fail('PRICE_CHANGE','改价须使用另一个已核实的道具编号')
      }
      for(const other of cardIds) {
        if(other===id)continue
        const row=await ctx.read('products',other,tx)
        if(row&&(row.productId===v.productId||row.previous?.productId===v.productId))ctx.fail('DUPLICATE_PRODUCT','该道具已用于其他卡种')
      }
      const version=current.version+1
      const next={...v,version,verified:v.enabled&&p.verified===true}
      if(next.effectiveAt>ctx.now)next.previous=active
      if(current.productId&&!current.version) {
        await ctx.ref('configs',versionId(ctx,id,0),tx).set({data:{kind:'product-history',cardId:id,version:0,
          value:current,updatedAt:ctx.now,reason:'调整前的原商品'}})
      }
      for(const value of current.productId===next.productId?[next]:[current,next]){
        if(!value.productId)continue
        await ctx.ref('configs',ctx.key('product-binding',value.productId),tx).set({data:{kind:'product-binding',
          productId:value.productId,price:value.price,days:value.days,cardId:id,version:value.version}})
      }
      await ctx.ref('configs',versionId(ctx,id,version),tx).set({data:{kind:'product-history',cardId:id,version,
        value:next,previous:current,updatedAt:ctx.now,updatedBy:ctx.actorId,reason:memo,verified:next.verified}})
      const {previous,...rest}=strip(stored)
      await ctx.ref('products',id,tx).set({data:{...rest,...next}})
      await ctx.ref('configs','runtime',tx).set({data:{...cfg,products:{...(cfg.products||{}),[id]:next},
        productsVersion:fee(cfg.productsVersion)+1,productsUpdatedAt:ctx.now}})
      await ctx.ref('configs',draftId,tx).remove()
      return {id,version,effectiveAt:next.effectiveAt,enabled:next.enabled}
    })
  }
  return {products,productChange}
}

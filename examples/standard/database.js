'use strict'
// Test-only CloudBase subset. Transactions are serialized and commit on
// success. The outbound server assembler excludes this entire directory.
const assert=require('node:assert/strict')
function database(){
  const data=new Map()
  const compare=fn=>v=>{
    const result=value=>fn(value,v)
    result.and=other=>value=>result(value)&&other(value)
    return result
  }
  const command={
    or:parts=>row=>parts.some(p=>matches(row,p)),
    and:parts=>row=>parts.every(p=>matches(row,p)),
    exists:expected=>val=>(val!==undefined)===expected,
    in:items=>val=>items.includes(val),neq:other=>val=>val!==other,
    gt:compare((a,b)=>a>b),lt:compare((a,b)=>a<b),
    gte:compare((a,b)=>a>=b),lte:compare((a,b)=>a<=b),set:value=>value
  }
  const matches=(row,cond)=>typeof cond==='function'?cond(row):Object.entries(cond).every(([k,v])=>{
    if(k.includes('.')){
      const [field,sub]=k.split('.')
      return row[field]?.some(it=>typeof v==='function'?v(it[sub]):it[sub]===v)
    }
    return typeof v==='function'?v(row[k]):v===row[k]
  })
  const collectionFor=store=>name=>{
    const getRows=()=>store.get(name)||new Map()
    function save(id,value){
      const rows=getRows()
      rows.set(id,structuredClone(value))
      store.set(name,rows)
    }
    return {
      doc(id){
        return {
          async get(){return {data:getRows().has(id)?{...structuredClone(getRows().get(id)),_id:id}:null}},
          async set({data}){assert.ok(!('_id' in data));save(id,data)},
          async update({data}){assert.ok(getRows().has(id));save(id,{...getRows().get(id),...data})},
          async remove(){getRows().delete(id)}
        }
      },
      where(filter){
        let limit=100,fields
        const sort=[]
        return {
          orderBy(k,d){sort.push([k,d]);return this},
          limit(n){limit=n;return this},
          field(f){fields=f;return this},
          async get(){
            const values=[...getRows()].map(([_id,v])=>({...v,_id})).filter(r=>matches(r,filter))
            values.sort((a,b)=>{
              for(const [k,d] of sort)if(a[k]!==b[k])return (d==='desc'?-1:1)*(a[k]>b[k]?1:-1)
              return 0
            })
            return {data:structuredClone(values.slice(0,limit).map(o=>fields?
              Object.fromEntries(Object.entries(o).filter(([k])=>k==='_id'||fields[k])):o))}
          }
        }
      }
    }
  }
  let queue=Promise.resolve()
  function runTransaction(fn){
    const run=queue.then(async()=>{
      const local=structuredClone(data)
      const result=await fn({collection:collectionFor(local)})
      for (const [k,rows] of local)data.set(k,rows)
      return result
    })
    queue=run.catch(()=>{})
    return run
  }
  return {collection:collectionFor(data),command,runTransaction,data}
}
module.exports={database}

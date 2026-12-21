const {stamp}=require('./page')
const known=n=>typeof n==='number' && Number.isFinite(n) && n>=0
const format=n=>!known(n)?'—':n>0&&n<.01?'<0.01':String(Math.round(n*100)/100)
const labels = {database:'文档数据库',storage:'云存储',functions:'云函数',gateway:'云调用',other:'其他服务'}
function units(n) {
  if(!known(n))return '—'
  return n>=1024 ? format(n/1024)+' GB' : format(n)+' MB'
}
function viewResources(data,clock,unconfigured=false) {
  const info=data||{}
  const {used,limit,from,to,fetchedAt}=info
  const ratio=known(used)&&known(limit)&&limit>0 ? used/limit : null
  const percent=known(ratio) ? format(ratio*100)+'%' : '—'
  const cycle=/^\d{4}-\d\d-\d\d$/
  const period=cycle.test(from)&&cycle.test(to)?from+' 至 '+to:'当前账期'
  const counters=[
    ['文档数据库',units(info.databaseMB),'本月容量'],
    ['云存储',units(info.storageMB),'本月容量'],
    ['云函数调用',format(info.calls),'本月 · 次'],
    ['数据库读取',format(info.reads),'今日 · 次'],
    ['数据库写入',format(info.writes),'今日 · 次']
  ].map(([name,value,unit])=>({name,value,unit}))
  const costs = Object.keys(labels).filter(k=>known(info.costs && info.costs[k]))
  const total = costs.reduce((sum,k)=>sum+info.costs[k],0)
  const bars=costs.map(k=>{
    const value=info.costs[k]
    return {name:labels[k],width:total?Math.min(100,100*value/total):0,text:format(value)+' 点'}
  }).sort((a,b)=>b.width-a.width)
  const ready=known(used)||bars.length>0||counters.some(row=>row.value!=='—')
  const age=known(fetchedAt) && fetchedAt>0 && clock>=fetchedAt ? clock-fetchedAt : null
  const stale=ready&&(age==null||age>900000)
  const leftPercent=known(ratio)?format(Math.max(0,1-ratio)*100)+'%':'—'
  const leftAngle=known(ratio)?Math.round(Math.max(0,1-ratio)*36000)/100:0
  const brief=[{...counters[0],name:'数据库'},counters[1],{...counters[2],name:'本月调用'}]
  return {period,ready,stale,percent,leftPercent,leftAngle,brief,angle:known(ratio)?Math.round(Math.min(ratio,1)*36000)/100:0,
    tone:!known(ratio)?'empty':ratio>=.9?'near':ratio>=.75?'watch':'normal',
    used:format(used),limit:format(limit),left:known(ratio)?format(Math.max(limit-used,0)):'—',
    counters,bars,showCosts:bars.length>0,readAt:age==null?'':stamp(fetchedAt),
    notice:!ready?(unconfigured?'尚未配置云资源监控。':'暂未获取云端用量，请在云开发控制台查看「套餐用量」。'):
      stale?'上次同步的数据，仅供参考。':'腾讯云统计有延迟。未返回的数据以横线表示。'}
}
module.exports={viewResources}

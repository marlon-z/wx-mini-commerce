const output=require('./export-file')
const target=require('../../utils/cloud-target').target()
const {bill} = require('../commerce-sdk/index')
const {MAX_FILE,cents,table,parse}=bill
const csv=(items,format)=>bill.csv(items,format,require('../../utils/commerce-options').itemLabel)

function choose() {
  return new Promise((resolve,reject)=>{
    wx.chooseMessageFile({count:1,type:'file',extension:['csv','txt'],
      success({tempFiles}){
        const f=tempFiles[0]
        if(!f||f.size>MAX_FILE)return reject(Error('文件不能超过 250 KB'))
        wx.getFileSystemManager().readFile({filePath:f.path,encoding:'utf8',success({data}){
          try{resolve(parse(data))}catch(err){reject(err)}
        },fail(){reject(Error('无法读取文件，请使用 UTF-8 账单'))}})
      },fail(e){if(/cancel/i.test(e.errMsg))resolve(null);else reject(Error('无法选择账单文件'))}})
  })
}
// Only the reviewed build selects the output adapter. A file path or scope
// must never be supplied by a page parameter, invoice field or cloud reply.
const prefix='wx-adm-trades-'+output.scope+'-'
const ttl=120000
const scoped=()=>target.dev===(output.scope==='dev')&&['dev','live'].includes(output.scope)
function clearExpired() {
  if(!scoped())return
  try{
    const fs=wx.getFileSystemManager(),root=wx.env.USER_DATA_PATH
    for(const name of fs.readdirSync(root)){
      if(!name.startsWith(prefix))continue
      const m=name.slice(prefix.length).match(/^(\d{13})\.csv$/)
      if(m&&Number(m[1])+ttl<=Date.now()){
        try{fs.unlinkSync(root+'/'+name)}catch(_){}
      }
    }
  }catch(_){}
}
async function deliver(content,authorized){
  if(!scoped()||typeof authorized!=='function'||!authorized())throw Error('导出权限已变化，请重新进入')
  const created=Date.now()
  const filePath=wx.env.USER_DATA_PATH+'/'+prefix+created+'.csv'
  const fs=wx.getFileSystemManager()
  let timer,active=true
  const valid=()=>active&&Date.now()>=created&&Date.now()<created+ttl&&authorized()
  try{
    fs.writeFileSync(filePath,content,'utf8')
    const expired=new Promise(resolve=>{timer=setTimeout(()=>{active=false;resolve(false)},ttl)})
    return await Promise.race([output.show({content,filePath,valid}),expired])
  }finally{
    active=false
    clearTimeout(timer)
    try{fs.unlinkSync(filePath)}catch(_){}
  }
}
module.exports={cents,table,parse,choose,csv,deliver,clearExpired,caption:output.caption,note:output.note}

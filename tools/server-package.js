'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {collectionsFor}=require('../modules/runtime/index')
const {inventory}=require('./release')
const kit=path.resolve(__dirname,'..')

// Copy the code reachable from the server entry. Never ship a simulated
// provider, tests, administrative mini-program UI or host credentials.
function assemble(destination,{appid='',version='1.0.0'}={}){
  const parent=path.resolve(destination)
  const directory=path.join(parent,'commerce')
  const record=inventory()
  if(typeof appid!=='string'||(appid&&!/^(touristappid|wx[a-f0-9]{16})$/.test(appid))||
     typeof version!=='string'||!/^\d+\.\d+\.\d+$/.test(version))throw Error('INVALID_CONFIG')
  const sdk={'wx-server-sdk':'4.0.2','tencentcloud-sdk-nodejs-tcb':'4.1.366'}
  const dependencies=new Set()
  function visit(file){
    const rel=path.relative(kit,file).split(path.sep).join('/')
    if(!/^(?:(?:modules|core|adapters)\/[a-z/-]+|client\/identifiers)\.js$/.test(rel)||
        !record.files[rel]||fs.realpathSync(file)!==file)throw Error('INVALID_SERVER_FILE')
    if(dependencies.has(file))return
    dependencies.add(file)
    const code=fs.readFileSync(file,'utf8')
    if(/\brequire\s*\((?!\s*['"])/.test(code))throw Error('DYNAMIC_SERVER_DEPENDENCY')
    for(const [,ref] of code.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)){
      if(['node:crypto','node:async_hooks'].includes(ref)||Object.hasOwn(sdk,ref))continue
      if(!ref.startsWith('.'))throw Error('UNDECLARED_SERVER_DEPENDENCY')
      visit(path.resolve(path.dirname(file),ref+'.js'))
    }
  }
  visit(path.join(kit,'adapters/cloudbase/function.js'))
  fs.mkdirSync(parent,{recursive:true,mode:0o700})
  if(fs.lstatSync(parent).isSymbolicLink())throw Error('SYMLINK_DESTINATION')
  fs.mkdirSync(directory,{mode:0o700})
  const write=(name,body)=>fs.writeFileSync(path.join(directory,name),body,{flag:'wx',mode:0o600})
  const json=(name,data)=>write(name,JSON.stringify(data,null,2)+'\n')
  for(const file of dependencies){
    const relative=path.relative(kit,file)
    fs.mkdirSync(path.dirname(path.join(directory,relative)),{recursive:true,mode:0o700})
    write(relative,fs.readFileSync(file))
  }
  json('package.json',{name:'commerce',version:record.version,private:true,main:'index.js',dependencies:sdk})
  json('application.json',{appid:appid==='touristappid'?'':appid,envId:'',scope:'dev',cards:[],version,
    triggerName:'reconcile',commerce:{version:record.version,sha256:record.sha256}})
  json('collections.json',{dev:collectionsFor('dev'),live:collectionsFor('live')})
  const input='./application.json',entry='./adapters/cloudbase/function'
  write('index.js',[
    "'use strict'",
    'const target=require('+JSON.stringify(input)+')',
    'const {createHandler}=require('+JSON.stringify(entry)+')',
    "const cloud=target.envId && target.appid ? require('wx-server-sdk') : undefined",
    "exports.main=createHandler({target,cloud})",
    ''
  ].join('\n'))
  return directory
}
module.exports={assemble}

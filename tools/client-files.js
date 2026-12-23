'use strict'
// This module runs on the build machine. Client paths are relative to miniprogram/.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const root=path.resolve(__dirname,'..')
const buildInfo='utils/commerce-sdk/build-info.js'
const APP_BUILD=/^\d+\.\d+\.\d+$/
const KIT_VERSION=/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/

// An upgrader may switch the dependency within one process. Avoid Node's JSON module cache.
function installedVersion(){
  const {version}=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'))
  assert.match(version,KIT_VERSION)
  return version
}

// A freshly assembled client always includes this kit. The host owns only its app build.
function buildInfoSource(build){
  assert.match(build,APP_BUILD,'请传入小程序构建号，例如 1.0.0')
  return 'module.exports = '+JSON.stringify({build,kitVersion:installedVersion()})+'\n'
}
// Only the new-build gate calls this. Never load a host file as a Node module.
function checkBuildInfo(source){
  const match=source.trim().match(/^(?:['"]use strict['"](?:\s*;)?\s*)?module\.exports\s*=\s*(\{[\s\S]*\})\s*;?$/)
  const invalid=buildInfo+' 格式错误，请用 buildInfoSource(小程序构建号) 生成'
  let info
  try { info=JSON.parse(match?.[1]) } catch { throw Error(invalid) }
  assert.match(info.build,APP_BUILD,invalid)
  assert.match(info.kitVersion,KIT_VERSION,invalid)
  const kitVersion=installedVersion()
  if(info.kitVersion!==kitVersion)throw Error(buildInfo+' 内置版本 '+info.kitVersion+' 与本次搭木源码 '+kitVersion+' 不符，请重新装配客户端')
  return {build:info.build,kitVersion}
}

const allowed=/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:js|json|wxss|wxml|wxs|png|jpg|svg)$/
function collect({standalone=false}={}){
  require('../ui/theme').check()
  const files=new Map(),seen=new Set()
  function add(name,file){
    assert.ok(allowed.test(name) && !seen.has(name.toLowerCase()) && name!==buildInfo,'Conflicting UI path '+name)
    assert.ok(fs.lstatSync(file).isFile()&&fs.realpathSync(file)===file,'Invalid client source '+name)
    files.set(name,file)
    seen.add(name.toLowerCase())
  }
  function visit(folder,prefix=''){
    assert.ok(fs.lstatSync(folder).isDirectory())
    for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
      const file=path.join(folder,entry.name),dest=prefix+entry.name
      if(entry.isDirectory())visit(file,dest+'/')
      else add(dest,file)
    }
  }
  for(const [name,dir] of [['client','utils/commerce-sdk'],['admin','admin/commerce-sdk']]){
    for(const entry of fs.readdirSync(path.join(root,name))){
      if(entry==='README.md'||(entry==='cashier.js'&&name==='client'&&!standalone))continue
      assert.match(entry,/^[a-z][a-z-]+\.js$/)
      add(dir+'/'+entry,path.join(root,name,entry))
    }
    assert.ok(files.has(dir+'/index.js'))
  }
  visit(path.join(root,'ui/shared'))
  if(standalone)visit(path.join(root,'ui/standalone'))
  return files
}
// Do not follow an existing link even for an intermediate directory.
function materialize(dest,files){
  fs.mkdirSync(dest,{recursive:true})
  assert.ok(fs.lstatSync(dest).isDirectory())
  const root=fs.realpathSync(dest)
  for(const [file] of files){
    assert.match(file,allowed)
    let p=root
    for (const segment of file.split('/').slice(0,-1)){
      p=path.join(p,segment)
      if(!fs.existsSync(p))fs.mkdirSync(p)
      assert.ok(fs.lstatSync(p).isDirectory(),'Refusing linked path: '+file)
    }
    const s=fs.lstatSync(path.join(root,file),{throwIfNoEntry:false})
    assert.ok(!s||s.isFile()&&s.nlink===1,'Unsafe destination: '+file)
  }
  for(const [file,source] of files)fs.copyFileSync(source,path.join(root,file))
}
function validate(folder){
  const names=new Set()
  function walk(dir,prefix=''){
    for(const f of fs.readdirSync(dir,{withFileTypes:true})){
      if(f.isDirectory())walk(path.join(dir,f.name),prefix+f.name+'/')
      else {assert.ok(f.isFile());names.add(prefix+f.name)}
    }
  }
  walk(folder)
  const load=f=>fs.readFileSync(path.join(folder,f),'utf8')
  const check=f=>assert.ok(names.has(f),'Missing client file: '+f)
  const resolve=(file,ref)=>ref.startsWith('/')?ref.slice(1):path.posix.join(path.posix.dirname(file),ref)
  const app=JSON.parse(load('app.json'))
  const pages=[...app.pages,...(app.subpackages||app.subPackages||[]).flatMap(p=>p.pages.map(n=>p.root+'/'+n))]
  assert.ok(pages.length && new Set(pages).size===pages.length)
  for(const page of pages)for(const ext of ['js','json','wxml','wxss'])check(page+'.'+ext)
  for(const name of names){
    if(name.endsWith('.js')){
      const js=load(name)
      new vm.Script(js,{filename:name})
      for(const [,ref] of js.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)){
        assert.ok(ref.startsWith('.'),'External dependency in '+name)
        const base=resolve(name,ref)
        assert.ok([base,base+'.js',base+'/index.js',base+'.json'].some(k=>names.has(k)),name+' missing '+ref)
      }
    }else if(name.endsWith('.json')){
      const page=JSON.parse(load(name))
      for(const ref of Object.values(page.usingComponents||{}))check(resolve(name,ref)+'.json')
    }else if(name.endsWith('.wxss')||name.endsWith('.wxml')){
      for(const [,ref] of load(name).matchAll(/(?:@import\s+|<(?:import|include)\s+src=)["']([^'"]+)['"]/g))check(resolve(name,ref))
    }
  }
  return pages
}
module.exports={collect,materialize,validate,buildInfo,buildInfoSource,checkBuildInfo}

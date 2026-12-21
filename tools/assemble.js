'use strict'
// One offline package. The app-specific runtime adapter and its secrets stay outside this kit.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {collect,materialize,validate,buildInfo}=require('./client-files')
const {inventory}=require('./release')
function assemble(directory,{appid='touristappid',projectname='通用商业系统',version='1.0.0'}={}){
  assert.match(appid,/^(?:touristappid|wx[a-f0-9]{16})$/)
  assert.match(version,/^\d+\.\d+\.\d+$/)
  const target=path.resolve(directory)
  const manifest=inventory()
  fs.mkdirSync(target,{mode:0o700})
  const app=path.join(target,'miniprogram')
  const write=(file,data)=>fs.writeFileSync(path.join(target,file),data,{flag:'wx'})
  materialize(app,collect({standalone:true}))
  write('miniprogram/'+buildInfo,'module.exports = '+JSON.stringify({build:version,kitVersion:manifest.version})+'\n')
  const pages=validate(app)
  require('./verify-console').verify(app)
  require('./server-package').assemble(path.join(target,'cloudfunctions'),{appid,version})
  write('project.config.json',JSON.stringify({appid,projectname,compileType:'miniprogram',miniprogramRoot:'miniprogram/',
    cloudfunctionRoot:'cloudfunctions/',setting:{es6:true,enhance:true,postcss:true,minified:true,ignoreUploadUnusedFiles:false}},null,2)+'\n')
  return {directory:target,kitVersion:manifest.version,sha256:manifest.sha256,pages}
}
if(require.main===module){
  const [dest,appid,...extra]=process.argv.slice(2)
  assert.ok(dest&&!extra.length,'node tools/assemble.js NEW_DIRECTORY [APPID]')
  console.log(JSON.stringify(assemble(dest,{appid}),null,2))
}
module.exports={assemble}

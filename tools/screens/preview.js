'use strict'
// Only use on the trusted kit source. The bundle and demo data are temporary.
const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process')
const [root='.',w='390',...names]=process.argv.slice(2)
const width=Number(w)
if(!Number.isInteger(width)||width<280||width>960||!names.every(name=>/^[a-z]+$/.test(name)))throw Error('Invalid preview options')
const dir=path.resolve(root)
const {assemble}=require(path.join(dir,'tools/assemble'))
const temp=fs.mkdtempSync('/tmp/commerce-compile-')
const project=path.join(temp,'project')
assemble(project)
const env={...process.env,WX_WIDTH:String(width),WX_DEMO_TIME:String(Date.now()),WX_DEMO_OUT:temp}
function run(entry,args,more={}){
  const r=spawnSync(process.execPath,[path.join(__dirname,entry+'.js'),...args],{env:{...env,...more},stdio:'inherit'})
  if(r.error||r.status!==0)throw r.error||Error('Failed: '+entry)
}
run('fixture',[project])
run('render',[project])
run('render',[project],{RENDER_TRADES:'1'})
run('capture-render',names)
console.log(path.join(temp,width===390?'rendered':'rendered-'+width))

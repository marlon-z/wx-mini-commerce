const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process')
const width=Number(process.env.WX_WIDTH||390)
const dir=(process.env.WX_DEMO_OUT||__dirname)+(width===390?'/rendered':'/rendered-'+width),chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const profile=fs.mkdtempSync('/tmp/wx-render-chrome-')
process.on('exit',()=>fs.rmSync(profile,{recursive:true,force:true}))
const args=process.argv.slice(2)
if(!args.every(name=>/^[a-z]+$/.test(name)))throw Error('Invalid page name')
for(const name of (args.length?args:fs.readdirSync(dir).filter(x=>/^[a-z]+\.html$/.test(x)).map(x=>x.slice(0,-5)))){
 const height=Math.ceil(Math.max(1,width/390)*({dashboard:1390,versions:1050,resources:1110,detail:1140,refund:850,history:850,member:820,finance:1390,orders:810,users:900,products:900}[name]||790))
 fs.writeFileSync(dir+'/'+name+'.device.html','<!doctype html><body style="margin:0"><iframe src="'+name+'.html" width="'+width+'" height="'+height+'" style="border:none;display:block"></iframe>')
 const target=dir+'/'+name+'.png'
 const result=spawnSync(chrome,['--headless','--disable-background-networking','--disable-sync','--no-first-run','--disable-default-apps','--no-default-browser-check','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND','--user-data-dir='+profile,'--window-size='+width+','+height,'--force-device-scale-factor=2','--hide-scrollbars','--screenshot='+target,'file://'+dir+'/'+name+'.device.html'],{timeout:9000})
 if(result.status!==0||!fs.existsSync(target))throw Error(name+' capture failed')
 console.log(name,fs.statSync(target).size)
}

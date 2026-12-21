'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {instruction}=require('../ui/shared/admin/studio/install-text')
for(const [file,section] of [['README.md','## 让 AI 接入'],['SKILL.md','## 2.0 标准接入指令']]){
  const dest=path.join(__dirname,'..',file)
  const text=fs.readFileSync(dest,'utf8')
  const at=text.indexOf(section)
  const open=text.indexOf('```text\n',at)
  const close=text.indexOf('\n```',open+8)
  if(at<0 || open<0 || close<0 || instruction.includes('```'))throw Error('Invalid prompt section in '+file)
  fs.writeFileSync(dest,text.slice(0,open+8)+instruction+text.slice(close))
}

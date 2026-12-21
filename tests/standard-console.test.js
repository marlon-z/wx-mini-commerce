'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { assemble } = require('../tools/assemble')
const { collect } = require('../tools/client-files')
const { audit } = require('../tools/verify-console')
const { instruction } = require('../ui/shared/admin/studio/install-text')
test('new and existing applications use the same dashboard, services and membership templates', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'console-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const folder = path.join(root, 'demo')
  assemble(folder)
  const app = path.join(folder,'miniprogram')
  const report = audit(app)
  assert.ok(report.checked > 50)
  assert.deepEqual(report.failures, [])
  assert.equal(report.cloud, '未联调')
  const shared = collect()
  for(const file of ['admin/index.wxml','admin/studio/search.js','admin/studio/resources.js','templates/membership.wxml']){
    assert.ok(shared.has(file))
    const local = path.join(app,file)
    const source = fs.readFileSync(local)
    fs.appendFileSync(local, '\n/* local override */')
    assert.ok(audit(app).failures.some(f=>f.includes(file)))
    fs.writeFileSync(local,source)
  }
  const appFile = path.join(app,'app.json')
  const config = JSON.parse(fs.readFileSync(appFile))
  config.subpackages[0].pages = config.subpackages[0].pages.filter(p=>p!=='studio/resources')
  fs.writeFileSync(appFile,JSON.stringify(config))
  assert.ok(audit(app).failures.some(f=>f.includes('studio/resources')))
})
test('onboarding prompt is identical in the two guides and on the phone',()=>{
  const expected='阅读 https://github.com/marlon-z/wx-mini-commerce 的 README.md 和 SKILL.md，按照规范为当前微信小程序完整接入最新兼容的正式版，完成测试后给我验收。'
  assert.equal(instruction,expected)
  for(const doc of ['README.md','SKILL.md']){
    const text=fs.readFileSync(path.join(__dirname,'..',doc),'utf8')
    assert.equal(text.split(expected).length,2,doc)
    assert.ok(text.includes('```text\n'+instruction+'\n```'),doc)
    assert.doesNotMatch(text,/codex\/commerce-2\.0/)
  }
})

test('the server probe checks actions under owner scope without writing or leaking identity or amounts', async()=>{
  const {probe}=require('../tools/verify-console')
  const {instance}=require('../examples/standard')
  const {admin}=instance({resources:async now=>({reads:0,calls:0,fetchedAt:now})})
  const calls=[]
  const run=action=>{calls.push(action);return admin(action)}
  const result=await probe(run)
  assert.deepEqual(calls,['profile','studio.overview','ops.health'])
  assert.deepEqual(result,{missing:[],overview:'可读取',resources:'可读取'})
  assert.equal((await probe(instance().admin)).resources,'未取得有效样本')
  const missing=await probe(async()=>({ok:true,profile:{role:'owner',permissions:[]}}))
  assert.ok(missing.missing.includes('studio.search'))
  await assert.rejects(probe(async()=>({ok:true,profile:{role:'finance',permissions:[]}})), /负责人/)
})

test('layout references are tracked by the source digest and stay out of the client', () => {
  const {inventory,compare} = require('../tools/release')
  const {files} = inventory()
  const images = Object.keys(files).filter(file=>/^docs\/screens\/.*\.png$/.test(file))
  assert.equal(images.length,15)
  const client = collect({standalone:true})
  for(const name of client.keys()) assert.doesNotMatch(name,/^(docs|tools)\//)
  const docs = fs.readFileSync(path.resolve(__dirname,'../docs/screens/README.md'),'utf8')
  for(const image of images) assert.ok(docs.includes('('+path.basename(image)+')'))
  const delta = compare({contracts:{},files},{contracts:{},files:{...files,[images[0]]:'visual review'}})
  assert.equal(delta.client,false)
})

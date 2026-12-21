'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {inventory, compare, readRelease} = require('../tools/release')
const root = path.join(__dirname,'..')
test('release manifest is reproducible and contains no environment settings or host paths', () => {
  const a=inventory(root)
  assert.deepEqual(a,inventory(root))
  assert.match(a.sha256,/^[0-9a-f]{64}$/)
  for(const key of Object.keys(a.files)) {
    assert.doesNotMatch(key,/\.env|\.pem$|\.key$|(?:^|\/)node_modules\//)
    if(!key.endsWith('.js'))continue
    const source=fs.readFileSync(path.join(root,key),'utf8')
    assert.doesNotMatch(source,/wx[a-f\d]{16}\b|adunit-[a-z0-9]{10,}|cloud\d-[a-z0-9]{12,}/i)
    // The UI resolves its application adapters in the assembled mini program.
    // tests/assemble.test.js checks all of these imports on the real output.
    if(key.startsWith('ui/'))continue
    for(const [,ref] of source.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)){
      const resolved=require.resolve(path.resolve(root,path.dirname(key),ref))
      assert.ok(resolved.startsWith(root+path.sep),key)
    }
  }
})
test('impact analysis distinguishes native code, shared settlement and package metadata',()=>{
  const before=inventory(root),after=structuredClone(before)
  after.files['modules/payment/verified-refunds.js']='changed'
  const receipt=compare(before,after)
  assert.equal(receipt.client,false)
  assert.deepEqual(receipt.server,['modules/payment/verified-refunds.js'])
  after.files['client/identifiers.js']='changed'
  const mixed=compare(before,after)
  assert.equal(mixed.client,true)
  assert.ok(mixed.server.includes('client/identifiers.js'))
  assert.equal(compare(before,before).changed.length,0)
  const config=structuredClone(before)
  config.files['admin/options.json']='new'
  config.files['client/states.json']='new'
  config.files['modules/admin/options.json']='new'
  config.files['index.js']='changed'
  assert.equal(compare(before,config).client,true)
  assert.deepEqual(compare(before,config).server,['index.js','modules/admin/options.json'])
})

test('archive manifest includes the checked release; historical pins remain readable',t=>{
  const a=inventory(root)
  assert.equal(a.version,a.release.version)
  assert.deepEqual(a.release,readRelease(root,a.version))
  assert.match(a.files['release.json'],/^[0-9a-f]{64}$/)

  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-release-'))
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}))
  fs.mkdirSync(path.join(directory,'contracts'))
  fs.writeFileSync(path.join(directory,'contracts/versions.json'),JSON.stringify(a.contracts))
  fs.writeFileSync(path.join(directory,'package.json'),JSON.stringify({name:a.name,version:'1.0.1',private:true}))
  assert.equal(inventory(directory).release,undefined)
  assert.throws(()=>readRelease(directory,'1.0.1'))
  fs.copyFileSync(path.join(root,'release.json'),path.join(directory,'release.json'))
  assert.throws(()=>inventory(directory))
})

test('page, component and stylesheet changes require a client review',()=>{
  const base={files:{},contracts:{}}
  for(const name of ['ui/shared/admin/studio/version.wxml','ui/shared/admin/base.wxss','ui/standalone/app.json','ui/shared/pages/orders/index.js']){
    assert.equal(compare(base,{...base,files:{[name]:'new'}}).client,true,name)
  }
  assert.equal(compare(base,{...base,files:{'docs/pages.md':'text'}}).client,false)
})

test('a full source archive including screen references is reproducible beyond the pipe buffer', t => {
  const {execFileSync}=require('node:child_process')
  const {createHash}=require('node:crypto')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'release-screen-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const checkout=path.join(dir,'checkout')
  const manifest=inventory(root)
  for(const file of Object.keys(manifest.files)){
    const target=path.join(checkout,file)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.copyFileSync(path.join(root,file),target)
  }
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args],{cwd:checkout})
  git('init','-q')
  git('add','-f','.')
  git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','Test source')
  const {pack}=require(path.join(checkout,'tools/release'))
  const bundle=pack(dir)
  assert.equal(bundle.sha256,manifest.sha256)
  const bytes=fs.readFileSync(bundle.out)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),bundle.archiveSha256)
  assert.throws(()=>pack(dir),{code:'EEXIST'})
  assert.deepEqual(fs.readFileSync(bundle.out),bytes)
})

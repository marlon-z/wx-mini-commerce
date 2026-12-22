'use strict'
// Deterministic source digest. Works with either an unpacked release archive
// or a Git checkout. No SDK execution, network calls or deployment side effects.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {execFileSync} = require('node:child_process')
const {validateRelease} = require('../modules/admin/update-policy')
const sha=data=>createHash('sha256').update(data).digest('hex')
const root=path.resolve(__dirname,'..')

function readRelease(directory,expectedVersion) {
  const data=JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'))
  return validateRelease(data,expectedVersion)
}

function inventory(directory=root) {
  const files={}
  function visit(parent){
    const cwd=path.join(directory,parent)
    for(const file of fs.readdirSync(cwd).sort()){
      if(!parent && ['.git','dist','node_modules','.DS_Store'].includes(file))continue
      const rel=parent?parent+'/'+file:file
      const target=path.join(directory,rel)
      const stat=fs.lstatSync(target)
      assert.ok(!stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile()),'Unexpected entry '+rel)
      if(stat.isDirectory()) visit(rel)
      else {
        assert.ok(/\.(?:js|json|md)$/.test(file)||file==='.gitignore'||
          rel==='.github/workflows/publish-catalog.yml'||rel==='.github/workflows/release-event.yml'||
          /^ui\/(?:shared|standalone)\/[a-zA-Z0-9_./-]+\.(?:wxml|wxss|wxs|png|jpg|svg)$/.test(rel)||
          /^docs\/screens\/[a-z][a-z-]*\.png$/.test(rel)||
          /^tools\/ci\/[a-z0-9_-]+\.ya?ml$/.test(rel),'Unexpected release file '+rel)
        files[rel]=sha(fs.readFileSync(target))
      }
    }
  }
  visit('')
  const pkg=JSON.parse(fs.readFileSync(path.join(directory,'package.json')))
  const api=JSON.parse(fs.readFileSync(path.join(directory,'contracts/versions.json')))
  assert.match(pkg.version,/^\d+\.\d+\.\d+(-[\w.-]+)?$/)
  assert.equal(pkg.private,true)
  const manifest={name:pkg.name,version:pkg.version,contracts:api,sha256:sha(JSON.stringify(files)),files}
  // Historical releases predate release.json and remain valid rollback pins.
  if(files['contracts/standalone.json']){
    const {files:standalone}=JSON.parse(fs.readFileSync(path.join(directory,'contracts/standalone.json')))
    assert.ok(Array.isArray(standalone)&&standalone.every(f=>Object.hasOwn(files,f)))
    manifest.standalone=standalone
  }
  if (files['release.json']) manifest.release=readRelease(directory,pkg.version)
  return manifest
}

function compare(before,after){
  const changed=[...new Set([...Object.keys(before.files),...Object.keys(after.files)])]
    .filter(file=>before.files[file]!==after.files[file]).sort()
  const client=changed.some(file=>/^ui\/(?:shared|standalone|theme)\/.*\.(?:js|json|wxml|wxss|wxs|png|jpg|svg)$/.test(file) || /^(?:client|admin)\/.*\.(js|json)$/.test(file))
  const server=changed.filter(file=>/^(?:modules|adapters|core)\/.*\.(js|json)$/.test(file) ||
    file==='index.js' || file==='client/identifiers.js')
  const incompatible=Object.keys(before.contracts).filter(id=>before.contracts[id]!==after.contracts[id])
  return {changed,client,server,incompatible}
}

function pack(destination){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  assert.equal(git('status','--porcelain','--untracked-files=all'),'','Commit a clean revision before packaging')
  const manifest=inventory()
  assert.ok(manifest.release,'A validated release.json is required for packaging')
  assert.deepEqual(git('ls-files','-z').split('\0').filter(Boolean).sort(),Object.keys(manifest.files).sort())
  const commit=git('rev-parse','HEAD')
  fs.mkdirSync(destination,{recursive:true})
  const out=path.join(destination,'wx-mini-commerce-'+manifest.version+'.tar.gz')
  // Reference images can exceed spawnSync's stdout limit. Stream Git's archive
  // directly to an exclusive file so we also preserve previous builds.
  const fd=fs.openSync(out,'wx')
  try {
    execFileSync('git',['archive','--format=tar.gz','--prefix=wx-mini-commerce/',commit],
      {cwd:root,stdio:['ignore',fd,'pipe']})
  } catch(error) {
    fs.unlinkSync(out)
    throw error
  } finally {
    fs.closeSync(fd)
  }
  const record={...manifest,commit,archiveSha256:sha(fs.readFileSync(out))}
  fs.writeFileSync(out+'.json',JSON.stringify(record,null,2)+'\n',{flag:'wx'})
  return {out,commit,sha256:record.sha256,archiveSha256:record.archiveSha256,release:record.release}
}
if(require.main===module){
  const [action,destination]=process.argv.slice(2)
  if(action==='digest')console.log(JSON.stringify(inventory(),null,2))
  else if(action==='pack'&&destination)console.log(JSON.stringify(pack(path.resolve(destination)),null,2))
  else throw Error('Usage: release.js digest | pack DIRECTORY')
}
module.exports={inventory,compare,pack,readRelease}

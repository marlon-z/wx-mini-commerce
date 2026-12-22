'use strict'

// Build Pages only from published tags. Never require any code from a tag,
// or include the checked-out project's credentials or files in the output.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {published}=require('./ci/release-source')
const {publishedTags,verifyRelease}=require('./stable')
const {inventory}=require('./release')
const {compareVersions,validateRelease}=require('../modules/admin/update-policy')

const repository='marlon-z/wx-mini-commerce'
const root=path.resolve(__dirname,'..')
const minimum='2.0.0'

function readTag(directory,tag){
  const {GITHUB_TOKEN,GH_TOKEN,...env}=process.env
  const git=(...args)=>execFileSync('git',args,{cwd:directory,env,encoding:'utf8'}).trim()
  const commit=git('rev-parse','--verify','refs/tags/'+tag+'^{commit}')
  assert.match(commit,/^[a-f0-9]{40}$/)
  // Reject links and submodules before extraction. Keep large archives off
  // stdout so image assets cannot overflow execFileSync's default buffer.
  const files=git('ls-tree','-r',commit).split('\n')
  assert.ok(files.every(line=>/^100(?:644|755) blob /.test(line)),'Unexpected tree entry in '+tag)
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-release-catalog-'))
  try{
    const archive=path.join(temp,'source.tar')
    const tree=path.join(temp,'tree')
    fs.mkdirSync(tree)
    git('archive','--format=tar','--output='+archive,commit)
    execFileSync('tar',['-xf',archive,'-C',tree],{env})
    const manifest=inventory(tree)
    assert.equal(manifest.name,require('../package.json').name)
    assert.equal(Object.keys(manifest.files).length,files.length,'Incomplete archive for '+tag)
    return {...manifest,commit}
  }finally{
    fs.rmSync(temp,{recursive:true,force:true})
  }
}

function buildCatalog(rows,directory=root){
  const tags=publishedTags(rows).filter(tag=>compareVersions(tag.slice(1),minimum)>=0)
  assert.ok(tags.includes('v'+minimum),'Missing base release v'+minimum)
  const byTag=new Map(rows.filter(r=>r?.draft===false&&r.prerelease===false).map(r=>[r.tag_name,r]))
  const releases=tags.map(tag=>{
    const row=byTag.get(tag)
    assert.equal(row.html_url,'https://github.com/'+repository+'/releases/tag/'+tag)
    assert.match(row.published_at,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/)
    const identity=readTag(directory,tag)
    verifyRelease(row,identity)
    const {version,commit,sha256}=identity
    const release=validateRelease(identity.release,tag.slice(1))
    return {version,commit,sha256,publishedAt:row.published_at,release}
  })
  return {schema:1,repository,version:releases[0].version,releases}
}

async function publishCatalog(destination,{directory=root,token=process.env.GITHUB_TOKEN,send}={}){
  const output=path.resolve(destination)
  assert.ok(!fs.existsSync(output),'Use a new Pages output directory')
  const rows=await published(repository,token,send)
  const catalog=buildCatalog(rows,directory)
  fs.mkdirSync(output)
  fs.writeFileSync(path.join(output,'latest.json'),JSON.stringify(catalog)+'\n',{flag:'wx'})
  fs.writeFileSync(path.join(output,'.nojekyll'),'',{flag:'wx'})
  return catalog
}

if(require.main===module){
  assert.ok(process.argv.length===3 && process.argv[2],'Usage: node tools/release-catalog.js OUTPUT_DIRECTORY')
  publishCatalog(process.argv[2]).then(result=>{
    console.log('Verified',result.releases.length,'releases through v'+result.version)
  }).catch(error=>{
    console.error('Release catalog failed:',error.message)
    process.exitCode=1
  })
}
module.exports={buildCatalog,publishCatalog}

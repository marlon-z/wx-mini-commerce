'use strict'

const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {inventory}=require('../tools/release')
const {buildCatalog,publishCatalog}=require('../tools/release-catalog')

const repository='marlon-z/wx-mini-commerce'
const publishedAt='2026-12-22T01:02:03Z'
const url=tag=>'https://github.com/'+repository+'/releases/tag/'+tag

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'commerce-catalog-test-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const directory=path.join(root,'kit')
  fs.mkdirSync(directory)
  const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=local@example.invalid',
    '-c','commit.gpgsign=false','-c','tag.gpgsign=false','-c','core.hooksPath=/dev/null',...args],
    {cwd:directory,encoding:'utf8'}).trim()
  git('init','-q')
  fs.mkdirSync(path.join(directory,'contracts'))
  fs.writeFileSync(path.join(directory,'contracts/versions.json'),'{}')
  fs.writeFileSync(path.join(directory,'index.js'),"throw Error('must never execute tagged code')")
  const write=(name,json)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(json))
  const entries=[],rows=[]
  for(const version of ['2.0.0','2.0.2','2.0.10']){
    const tag='v'+version
    const release={version,minimum:'1.0.0',notes:['测试 '+version],cloud:true,client:false,
      review:false,migration:false,compatible:true,rollback:true,cloudOnly:true}
    write('package.json',{version,name:require('../package.json').name,private:true})
    write('release.json',release)
    git('add','.')
    git('commit','-qm',tag)
    git('tag','-a',tag,'-m',tag)
    const commit=git('rev-parse','HEAD')
    const {sha256}=inventory(directory)
    rows.push({tag_name:tag,html_url:url(tag),draft:false,prerelease:false,published_at:publishedAt,
      body:'human notes\ncommerce-commit: '+commit+'\ncommerce-sha256: '+sha256})
    entries.unshift({version,commit,sha256,publishedAt,release})
  }
  // A later docs commit can retain the release number but never its digest.
  fs.writeFileSync(path.join(directory,'README.md'),'later edit')
  git('add','.')
  git('commit','-qm','docs')
  return {directory,git,rows,output:path.join(root,'public'),
    expected:{schema:1,repository,version:'2.0.10',releases:entries}}
}

test('Pages uses verified tag trees, numeric stable order and a single credential-free catalog',async t=>{
  const {directory,rows,output,expected}=fixture(t)
  const send=async (request,options)=>{
    assert.equal(request,'https://api.github.com/repos/'+repository+'/releases?per_page=100&page=1')
    assert.equal(options.headers.Authorization,'Bearer read-test')
    assert.equal(options.redirect,'error')
    return Response.json([...rows,{...rows[0],tag_name:'v1.1.0',body:''},
      {...rows[0],tag_name:'v9.0.0',prerelease:true},{...rows[0],tag_name:'v8.0.0',draft:true}])
  }
  await publishCatalog(output,{directory,token:'read-test',send})
  assert.deepEqual(fs.readdirSync(output).sort(),['.nojekyll','latest.json'])
  const result=fs.readFileSync(path.join(output,'latest.json'),'utf8')
  assert.deepEqual(JSON.parse(result),expected)
  assert.doesNotMatch(result,/read-test|human notes|html_url/)
  await assert.rejects(publishCatalog(output,{directory,token:'read-test',send}))
  assert.equal(fs.readFileSync(path.join(output,'latest.json'),'utf8'),result)
})

test('catalog fails closed on missing or tampered publication evidence and does not publish partial data',async t=>{
  const {rows,directory,output}=fixture(t)
  // Unpublished or withdrawn Git tags do not count as Releases.
  assert.equal(buildCatalog(rows.slice(0,2),directory).version,'2.0.2')
  for(const invalid of [[],rows.slice(1),[...rows,rows[1]]]){
    assert.throws(()=>buildCatalog(invalid,directory))
  }
  for(const bad of [{html_url:'https://example.invalid'},{published_at:null},{body:''},
      {body:rows[0].body.replace(/sha256: .+/,'sha256: '+'a'.repeat(64))},
      {body:rows[0].body.replace(/commit: .+/,'commit: '+'b'.repeat(40))}]){
    assert.throws(()=>buildCatalog([{...rows[0],...bad},...rows.slice(1)],directory))
  }
  const send=async()=>Response.json(rows.slice(1))
  await assert.rejects(publishCatalog(output,{directory,token:'test',send}))
  assert.equal(fs.existsSync(output),false)
})

test('a moved annotated tag never borrows the current working tree release declaration',t=>{
  const {rows,directory,git}=fixture(t)
  git('tag','-f','v2.0.10','HEAD')
  assert.throws(()=>buildCatalog(rows,directory))
})

test('inventory accepts only the public Pages workflows, not unrelated automation',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-allowlist-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const workflow=path.join(root,'.github','workflows')
  fs.mkdirSync(workflow,{recursive:true})
  fs.mkdirSync(path.join(root,'contracts'))
  fs.writeFileSync(path.join(root,'contracts','versions.json'),'{}')
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({version:'2.0.3',private:true}))
  fs.writeFileSync(path.join(workflow,'publish-catalog.yml'),'name: Publish')
  fs.writeFileSync(path.join(workflow,'release-event.yml'),'name: Notify')
  assert.ok(inventory(root).files['.github/workflows/release-event.yml'])
  assert.ok(inventory(root).files['.github/workflows/publish-catalog.yml'])
  fs.writeFileSync(path.join(workflow,'unrelated.yml'),'name: Unrelated')
  assert.throws(()=>inventory(root),/Unexpected release file/)
})

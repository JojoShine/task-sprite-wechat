import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
const checker=resolve('scripts/check-weapp-bundle.mjs')
async function fixture(run){
 const dir=await mkdtemp(join(tmpdir(),'sprite-bundle-'))
 const root=join(dir,'dist'),page='pages/business/task-list/index'
 await mkdir(join(root,'pages/business/task-list'),{recursive:true})
 const app={entryPagePath:page,pages:[page]}
 for(const ext of ['js','json','wxml'])await writeFile(join(root,page+'.'+ext),ext==='json'?'{}':'')
 try{await run({root,app,check:async()=>{await writeFile(join(root,'app.json'),JSON.stringify(app));return spawnSync(process.execPath,[checker],{cwd:dir,encoding:'utf8'})}})}finally{await rm(dir,{recursive:true,force:true})}
}
test('accepts an explicit home entry with all page files present',()=>fixture(async({check})=>assert.equal((await check()).status,0)))
test('rejects a package that can cold launch outside the task home',()=>fixture(async({app,check})=>{app.entryPagePath='pages/webview/index';const result=await check();assert.notEqual(result.status,0);assert.match(result.stderr,/入口/)}))
test('rejects bundled WebP images that can disappear on iPhone',()=>fixture(async({root,check})=>{await writeFile(join(root,'common.js'),'const header="/assets/tasks-header.webp"');const result=await check();assert.notEqual(result.status,0);assert.match(result.stderr,/WebP/)}))
test('rejects a missing packaged illustration',()=>fixture(async({root,check})=>{await writeFile(join(root,'common.js'),'const header="/assets/tasks-header.png"');const result=await check();assert.notEqual(result.status,0);assert.match(result.stderr,/图片/)}))

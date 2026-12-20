import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { resolve, relative } from 'node:path'
const root=resolve('dist')
async function files(path){const entries=await readdir(path,{withFileTypes:true});return (await Promise.all(entries.map(entry=>entry.isDirectory()?files(resolve(path,entry.name)):[resolve(path,entry.name)]))).flat()}
const all=await files(root)
const unresolved=[]
for(const path of all.filter(path=>path.endsWith('.js'))){const content=await readFile(path,'utf8');for(const match of content.matchAll(/\bprocess\.env\.([A-Z_][A-Z0-9_]*)/g))unresolved.push(`${relative(root,path)}: ${match[1]}`)}
assert.deepEqual(unresolved,[],`小程序产物含有未替换的 Node 环境变量，请在构建配置中明确声明：\n${unresolved.join('\n')}`)
const app=JSON.parse(await readFile(resolve(root,'app.json'),'utf8'))
assert.equal(app.entryPagePath,'pages/business/task-list/index','小程序入口必须直接打开任务首页')
assert.equal(app.pages[0],app.entryPagePath,'默认页面必须与入口一致')
for(const path of all.filter(path=>path.endsWith('.js')||path.endsWith('.wxss'))){
 const content=await readFile(path,'utf8')
 assert.ok(!/\.webp\b/i.test(content),`iPhone 发布产物仍引用 WebP：${relative(root,path)}`)
 for(const match of content.matchAll(/["'\(](\/?(?:assets\/|pages\/business\/task-edit\/assets\/)[^"'\)\s]+\.png)/g))assert.ok(all.includes(resolve(root,match[1].replace(/^\//,''))),`包内图片缺失：${match[1]}`)
}
const subPackages=app.subPackages||app.subpackages||[]
const pages=[...app.pages,...subPackages.flatMap(group=>group.pages.map(page=>`${group.root}/${page}`))]
for(const page of pages){for(const extension of ['.js','.json','.wxml'])assert.ok(all.includes(resolve(root,page+extension)),`页面产物缺失：${page+extension}`)}
const sizes=await Promise.all(all.map(async path=>({name:relative(root,path),bytes:(await stat(path)).size})))
const bundleBytes=sizes.filter(file=>!subPackages.some(group=>file.name.startsWith(group.root+'/'))).reduce((sum,file)=>sum+file.bytes,0)
for(const group of subPackages){const bytes=sizes.filter(file=>file.name.startsWith(group.root+'/')).reduce((sum,file)=>sum+file.bytes,0);assert.ok(bytes<=2*1024*1024,`分包 ${group.root} 超过2MB：${bytes} bytes`);console.log(`Subpackage ${group.root}: ${bytes} bytes`)}
assert.ok(bundleBytes<=2*1024*1024,`小程序主包超过2MB：${bundleBytes} bytes`)
console.log(`Main package: ${bundleBytes} bytes / ${2*1024*1024} bytes`)
console.log(`Verified ${pages.length} mini-program pages; no runtime Node environment references`)

import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
if(!existsSync(join(root,'.env.local')))throw new Error('缺少 .env.local，请按 docker/local/README.md 配置本地服务。')
const context=spawnSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'})
if(context.status)throw new Error('无法连接本机 Docker，请先启动 Docker Desktop。')
const host=context.stdout.trim()
if(!host.startsWith('unix://'))throw new Error('本地联调需要本机 Docker context。')
const directory=mkdtempSync(join(tmpdir(),'task-sprite-docker-'))
try {
  // Public base images do not need the desktop credential store.
  const original=join(homedir(),'.docker','config.json')
  const config=existsSync(original)?JSON.parse(readFileSync(original,'utf8')):{}
  writeFileSync(join(directory,'config.json'),JSON.stringify({auths:{},cliPluginsExtraDirs:[...(config.cliPluginsExtraDirs||[]),join(homedir(),'.docker','cli-plugins')]}),{mode:0o600})
  const mailEnvFile=process.env.TASK_SPRITE_MAIL_ENV_FILE||join(homedir(),'.config','task-sprite','report-smtp.env')
  const result=spawnSync('docker',['compose','--env-file','.env.local','-f','docker/local/compose.yaml','up','-d','--build','--wait'],{cwd:root,env:{...process.env,TASK_SPRITE_MAIL_ENV_FILE:mailEnvFile,DOCKER_CONTEXT:'',DOCKER_CONFIG:directory,DOCKER_HOST:host},stdio:'inherit'})
  if(result.error)throw result.error
  if(result.status!==0)process.exitCode=result.status??1
  else console.log('Task Sprite local API: http://127.0.0.1:3102')
} finally {rmSync(directory,{recursive:true,force:true})}

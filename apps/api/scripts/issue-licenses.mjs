import { createHash, randomInt, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, realpath, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

// Deliberately private: explicit output file, no HTTP endpoint or startup seeding.
const args=process.argv.slice(2).filter(arg=>arg!=='--')
const options={count:3,output:''}
let valid=true
for(let i=0;i<args.length;i+=2) {
  if(args[i]==='--output' && !options.output && args[i+1]) options.output=args[i+1]
  else if(args[i]==='--count' && /^[1-9][0-9]*$/.test(args[i+1]??'')) options.count=Number(args[i+1])
  else valid=false
}
if(!valid || !options.output || !Number.isSafeInteger(options.count) || !process.env.DATABASE_URL) {
  console.error('Usage: DATABASE_URL=... pnpm --filter @template/api licenses:issue -- --output /absolute/repository/.local/licenses.json [--count 3]')
  process.exit(2)
}
const privateDirectory=fileURLToPath(new URL('../../../.local/',import.meta.url))
const output=resolve(options.output)
if(dirname(output)!==resolve(privateDirectory)) {
  console.error('Output must be a new file directly inside this repository’s .local directory')
  process.exit(2)
}
let file, db, committed=false
try {
  await mkdir(privateDirectory,{recursive:true,mode:0o700})
  if(await realpath(privateDirectory)!==resolve(privateDirectory)) throw new Error('Unsafe output directory')
  // Exclusive creation prevents replacement, including symlinks and existing code files.
  file=await open(output,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600)
  await file.chmod(0o600)
  db=new pg.Client({connectionString:process.env.DATABASE_URL})
  await db.connect();await db.query('BEGIN')
  const issuedAt=new Date()
  const licenses=[]
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  for(let i=0;i<options.count;i++) {
    const code='TS-'+Array.from({length:24},()=>alphabet[randomInt(alphabet.length)]).join('').match(/.{4}/g).join('-')
    const accountId=randomUUID(), hash=createHash('sha256').update(code.replace(/-/g,'')).digest('hex')
    await db.query('INSERT INTO task_sprite_accounts (user_id) VALUES ($1)',[accountId])
    await db.query('INSERT INTO task_sprite_licenses (id,account_id,code_hash,code_hint,expires_at,device_limit) VALUES ($1,$2,$3,$4,NULL,3)',[randomUUID(),accountId,hash,code.slice(-4)])
    licenses.push({code,accountId,expiresAt:null,durationDays:365,deviceLimit:3})
  }
  await file.writeFile(JSON.stringify({issuedAt:issuedAt.toISOString(),licenses},null,2)+'\n')
  await file.sync()
  await db.query('COMMIT');committed=true
  console.log(`Issued ${licenses.length} licenses to the private output file`)
} catch {
  if(db && !committed) await db.query('ROLLBACK').catch(()=>{})
  if(file && !committed) await unlink(output).catch(()=>{})
  console.error('License issuance failed; existing output files are never overwritten. No codes were printed.')
  process.exitCode=1
} finally {
  await file?.close();await db?.end()
}

import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import pg from 'pg'
describe.skipIf(!process.env.TEST_DATABASE_URL)('Private license issuer',()=>{
 it('issues exactly three private pending one-year three-slot codes, hashes only, and refuses overwrites',async()=>{
  const output=resolve('../../.local/issuer-test-'+randomUUID()+'.json')
  const run=(args:string[])=>spawnSync(process.execPath,['scripts/issue-licenses.mjs',...args],{env:{...process.env,DATABASE_URL:process.env.TEST_DATABASE_URL},encoding:'utf8'})
  const db=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});await db.connect()
  let accounts:string[]=[]
  try {
   const result=run(['--output',output]);expect(result.status,result.stderr).toBe(0)
   const data=JSON.parse(await readFile(output,'utf8')) as {licenses:{code:string;accountId:string;expiresAt:null;durationDays:number;deviceLimit:number}[]}
   accounts=data.licenses.map(l=>l.accountId)
   expect(data.licenses).toHaveLength(3);expect((await stat(output)).mode&0o777).toBe(0o600)
   for(const item of data.licenses) {
    expect(item.code).toMatch(/^TS-(?:[A-HJ-NP-Z2-9]{4}-){5}[A-HJ-NP-Z2-9]{4}$/)
    expect(result.stdout+result.stderr).not.toContain(item.code)
    const row=(await db.query('SELECT * FROM task_sprite_licenses WHERE account_id=$1',[item.accountId])).rows[0]
    expect(row.code_hash).toBe(createHash('sha256').update(item.code.replace(/-/g,'')).digest('hex'))
    expect(row.device_limit).toBe(3);expect(row.expires_at).toBeNull();expect(row.duration_days).toBe(365);expect(item.expiresAt).toBeNull()
    expect((await db.query('SELECT count(*)::int AS count FROM task_sprite_devices WHERE user_id=$1',[item.accountId])).rows[0].count).toBe(0)
   }
   expect(run(['--output',output]).status).not.toBe(0)
   expect(run([]).status).not.toBe(0)
   expect(run(['--count','0','--output',output]).status).not.toBe(0)
  } finally {
   await db.query('DELETE FROM task_sprite_accounts WHERE user_id=ANY($1::uuid[])',[accounts]);await db.end();await unlink(output).catch(()=>{})
  }
 })
})

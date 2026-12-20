import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
describe.skipIf(!process.env.TEST_DATABASE_URL)('License migration preservation',()=>{
 it('preserves legacy tasks and receipts, removes their User ownership, and revokes old binding sessions',async()=>{
  const db=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});await db.connect()
  const schema='license_migration_'+randomUUID().replace(/-/g,''), user=randomUUID(), device=randomUUID()
  try {
   await db.query('BEGIN');await db.query(`CREATE SCHEMA "${schema}"`);await db.query(`SET LOCAL search_path TO "${schema}"`)
   await db.query('CREATE TABLE users (id UUID PRIMARY KEY)')
   await db.query(await readFile('prisma/migrations/20261114000000_add_task_sprite/migration.sql','utf8'))
   await db.query('INSERT INTO users (id) VALUES ($1)',[user])
   await db.query('INSERT INTO task_sprite_accounts (user_id,revision) VALUES ($1,8)',[user])
   await db.query('INSERT INTO task_sprite_tasks (user_id,id,revision,payload) VALUES ($1,$2,8,$3)',[user,'legacy',JSON.stringify({title:'Preserved task'})])
   await db.query('INSERT INTO task_sprite_receipts (user_id,mutation_id,result) VALUES ($1,$2,$3)',[user,'legacy-receipt',JSON.stringify({status:'accepted'})])
   await db.query('INSERT INTO task_sprite_devices (id,user_id,token_hash,name,expires_at) VALUES ($1,$2,$3,$4,$5)',[device,user,'old-hash','old device',new Date(Date.now()+86400000)])
   await db.query(await readFile('prisma/migrations/20261114100000_task_sprite_licenses/migration.sql','utf8'))
   await db.query('DELETE FROM users WHERE id=$1',[user])
   expect((await db.query('SELECT revision FROM task_sprite_accounts')).rows).toEqual([{revision:8}])
   expect((await db.query('SELECT payload FROM task_sprite_tasks')).rows).toEqual([{payload:{title:'Preserved task'}}])
   expect((await db.query('SELECT result FROM task_sprite_receipts')).rows).toEqual([{result:{status:'accepted'}}])
   const migrated=(await db.query('SELECT revoked_at,license_id FROM task_sprite_devices')).rows[0]
   expect(migrated.revoked_at).toBeInstanceOf(Date);expect(migrated.license_id).toBeNull()
  } finally {await db.query('ROLLBACK');await db.end()}
 })
})

import{randomUUID}from'node:crypto'
import{PrismaPg}from'@prisma/adapter-pg'
import{PrismaClient}from'../../../generated/prisma/client.js'
import{LicenseAdminService}from'./license-admin.service.js'
import{TaskDeviceService}from'./task-device.service.js'
describe.skipIf(!process.env.TEST_DATABASE_URL)('Admin license lifecycle',()=>{
 const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:process.env.TEST_DATABASE_URL!})}),admin=new LicenseAdminService(prisma),devices=new TaskDeviceService(prisma),accounts:string[]=[]
 beforeEach(()=>vi.stubEnv('TASK_SPRITE_LICENSE_ENCRYPTION_KEY','a'.repeat(64)))
 afterEach(()=>vi.unstubAllEnvs())
 afterEach(async()=>{await prisma.taskSpriteAccount.deleteMany({where:{userId:{in:accounts.splice(0)}}})});afterAll(()=>prisma.$disconnect())
 async function issue(){const result=await admin.generate({count:2,durationDays:365,deviceLimit:3,label:'test-'+randomUUID()});accounts.push(...result.licenses.map(x=>x.accountId));return result}
 it('generates separate pending workspaces and never returns full codes from the list',async()=>{
  const result=await issue();expect(result.licenses).toHaveLength(2);expect(new Set(result.licenses.map(x=>x.code)).size).toBe(2)
  const listing=await admin.list({search:result.batchId});expect(listing.total).toBe(2)
  for(const license of result.licenses){expect(license.code).toMatch(/^TS-(?:[A-HJ-NP-Z2-9]{4}-){5}[A-HJ-NP-Z2-9]{4}$/);expect(JSON.stringify(listing)).not.toContain(license.code)}
  expect(listing.licenses[0]).toMatchObject({status:'pending',expiresAt:null,durationDays:365,devicesUsed:0})
  await expect(admin.generate({count:501})).rejects.toThrow()
 })
 it('renews unused codes without starting them, and serializes renewal with first activation',async()=>{
  const {licenses}=await issue(),l=licenses[0];await admin.renew(l.id,{days:30});const started=await devices.activate({code:l.code,installationId:randomUUID(),deviceName:'Admin test'})
  const row=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:l.id}});expect(row.expiresAt!.getTime()-row.activatedAt!.getTime()).toBe(395*86400000)
  await admin.renew(l.id,{days:20});const after=await devices.authenticate(started.deviceToken);expect(after.userId).toBe(l.accountId)
  expect((await prisma.taskSpriteDevice.findFirstOrThrow({where:{licenseId:l.id}})).expiresAt.getTime()).toBe(row.expiresAt!.getTime()+20*86400000)
 })
 it('disables all license access without deleting tasks and preserves individually revoked devices on renewal',async()=>{
  const {licenses}=await issue(),l=licenses[0];const a=await devices.activate({code:l.code,installationId:randomUUID(),deviceName:'One'}),b=await devices.activate({code:l.code,installationId:randomUUID(),deviceName:'Two'})
  const independent=await devices.activate({code:l.code,installationId:randomUUID(),deviceName:'Independently expired'});
  const independentId=(await devices.authenticate(independent.deviceToken)).deviceId;await prisma.taskSpriteDevice.update({where:{id:independentId},data:{expiresAt:new Date(0)}})
  const identity=await devices.authenticate(b.deviceToken);await devices.revoke(l.accountId,identity.deviceId)
  await prisma.taskSpriteTask.create({data:{userId:l.accountId,id:'preserve',revision:1,payload:{title:'keep'},deleted:false}})
  await admin.setDisabled(l.id,{disabled:true});await expect(devices.authenticate(a.deviceToken)).rejects.toThrow();await expect(devices.activate({code:l.code,installationId:randomUUID(),deviceName:'Three'})).rejects.toThrow()
  await admin.renew(l.id,{days:10});await expect(devices.authenticate(a.deviceToken)).rejects.toThrow();await admin.setDisabled(l.id,{disabled:false});expect((await devices.authenticate(a.deviceToken)).userId).toBe(l.accountId);await expect(devices.authenticate(b.deviceToken)).rejects.toThrow();await expect(devices.authenticate(independent.deviceToken)).rejects.toThrow();expect(await prisma.taskSpriteTask.count({where:{userId:l.accountId}})).toBe(1)
 })
 it('extends an expired code from now and retains legacy fixed expiration during activation',async()=>{
  const {licenses}=await issue(),l=licenses[0],expiry=new Date(Date.now()+86400000)
  await prisma.taskSpriteLicense.update({where:{id:l.id},data:{expiresAt:expiry}});const a=await devices.activate({code:l.code,installationId:randomUUID(),deviceName:'Legacy'});expect(a.license.expiresAt).toBe(expiry.toISOString())
  await prisma.taskSpriteLicense.update({where:{id:l.id},data:{expiresAt:new Date(0)}});const before=Date.now();await admin.renew(l.id,{days:3});const updated=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:l.id}});expect(updated.expiresAt!.getTime()).toBeGreaterThanOrEqual(before+3*86400000);expect((await devices.authenticate(a.deviceToken)).userId).toBe(l.accountId)
 })
 it('copies a new code after reloading without exposing plaintext in stored rows or listings',async()=>{
  const {licenses}=await issue(),l=licenses[0];const row=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:l.id}})
  expect(JSON.stringify(row)).not.toContain(l.code)
  expect(await new LicenseAdminService(prisma).copy(l.id)).toEqual({code:l.code})
  expect((await admin.list({search:l.code})).licenses[0].canCopy).toBe(true)
  await prisma.taskSpriteLicense.update({where:{id:l.id},data:{codeCiphertext:null}})
  await expect(admin.copy(l.id)).rejects.toThrow('旧码')
 })
 it('increases only the chosen license device limit without changing its existing bindings or expiry',async()=>{
  const {licenses}=await issue(),l=licenses[0];await devices.activate({code:l.code,installationId:randomUUID(),deviceName:'Keep this computer'})
  const before=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:l.id}}),binding=await prisma.taskSpriteDevice.findMany({where:{licenseId:l.id}})
  await Promise.all([admin.addDevices(l.id,{count:1}),admin.addDevices(l.id,{count:2})])
  const after=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:l.id}})
  expect(after.deviceLimit).toBe(6);expect(after.expiresAt).toEqual(before.expiresAt);expect(await prisma.taskSpriteDevice.findMany({where:{licenseId:l.id}})).toEqual(binding)
  expect((await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:licenses[1].id}})).deviceLimit).toBe(3)
  await expect(admin.addDevices(l.id,{count:0})).rejects.toThrow();await expect(admin.addDevices(l.id,{count:100})).rejects.toThrow()
 })

 it('edits and clears one license remark without changing its batch peers',async()=>{
  const issued=await issue(),a=issued.licenses[0],b=issued.licenses[1]
  const before=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:b.id}})
  await admin.updateRemark(a.id,{remark:'  客户测试电脑  '})
  expect((await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:a.id}})).batchLabel).toBe('客户测试电脑')
  expect((await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:b.id}})).batchLabel).toBe(before.batchLabel)
  await admin.updateRemark(a.id,{remark:''})
  expect((await prisma.taskSpriteLicense.findUniqueOrThrow({where:{id:a.id}})).batchLabel).toBe('')
  await expect(admin.updateRemark(a.id,{remark:'长'.repeat(61)})).rejects.toThrow()
 })
 it('repairs a legacy Mac label only for the authenticated Windows installation',async()=>{
  const {licenses}=await issue(),license=licenses[0],installationId='0000002a-1234-4123-8123-123456789abc'
  const activated=await devices.activate({code:license.code,installationId,deviceName:'Task Sprite · Mac'})
  const identity=await devices.authenticate(activated.deviceToken)
  await devices.deviceStatus(license.accountId,identity.deviceId,{platform:'windows',installationId})
  expect((await devices.list(license.accountId))[0].name).toBe('Windows · 0042')
  await expect(devices.deviceStatus(license.accountId,identity.deviceId,{platform:'macos',installationId:randomUUID()})).rejects.toThrow()
  expect((await devices.list(license.accountId))[0].name).toBe('Windows · 0042')
 })

})

import { randomBytes, randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../../generated/prisma/client.js'
import { TaskDeviceService } from './task-device.service.js'
import { hashToken } from '../../auth/session.service.js'
describe.skipIf(!process.env.TEST_DATABASE_URL)('Task Sprite licenses', () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL! }) })
  const service = new TaskDeviceService(prisma)
  const accounts: string[] = [], users: string[] = []
  async function license(extra = {}) {
    const code = 'TS-' + Array.from(randomBytes(24), n=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n%32]).join('').match(/.{4}/g)!.join('-')
    const account = await prisma.taskSpriteAccount.create({ data: { userId: randomUUID() } }); accounts.push(account.userId)
    await prisma.taskSpriteLicense.create({ data: { accountId: account.userId, codeHash: hashToken(code.replace(/-/g,'')), codeHint: code.slice(-4), expiresAt: new Date(Date.now()+86400000), ...extra } })
    return { code, accountId: account.userId }
  }
  async function user() { const u=await prisma.user.create({data:{wechatOpenId:'license-test-'+randomUUID()}});users.push(u.id);return u.id }
  const activate = (code: string, installationId=randomUUID(), extra={}) => service.activate({code,installationId,deviceName:'Test desktop',...extra})
  afterEach(async () => { await prisma.taskSpriteAccount.deleteMany({where:{userId:{in:accounts.splice(0)}}});await prisma.user.deleteMany({where:{id:{in:users.splice(0)}}}) })
  afterAll(async () => { await prisma.$disconnect() })
  it('serializes concurrent installations and counts repeated activation once', async () => {
    const l=await license(), installation=randomUUID()
    await activate(l.code,installation)
    expect((await activate(l.code.toLowerCase().replace(/-/g,' '),installation)).license.devicesUsed).toBe(1)
    const results=await Promise.allSettled(Array.from({length:4},()=>activate(l.code)))
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(2)
    expect((await prisma.taskSpriteDevice.count({where:{userId:l.accountId,revokedAt:null}}))).toBe(3)
  })
  it('claims one workspace for multiple OpenIDs without consuming a desktop slot', async()=>{
    const l=await license(), a=await user(), b=await user()
    expect(await service.current(a)).toBeNull()
    expect(await service.claim(a,{code:l.code})).toMatchObject({accountId:l.accountId,devicesUsed:0})
    expect(await service.claim(b,{code:l.code})).toMatchObject({accountId:l.accountId,devicesUsed:0})
    expect(await service.resolveAccount(a)).toBe(l.accountId)
    expect(await service.resolveAccount(b)).toBe(l.accountId)
  })
  it('rejects invalid, expired and revoked codes and unlicensed users', async()=>{
    await expect(activate('TS-invalid')).rejects.toThrow()
    for(const extra of [{expiresAt:new Date(0)},{revokedAt:new Date()}]) {
      const l=await license(extra)
      await expect(activate(l.code)).rejects.toThrow()
      await expect(service.claim(await user(),{code:l.code})).rejects.toThrow()
    }
    await expect(service.resolveAccount(await user())).rejects.toThrow()
  })
  it('allows expired-license device management while denying synchronization',async()=>{
    const l=await license(), u=await user(), result=await activate(l.code)
    await service.claim(u,{code:l.code})
    await prisma.taskSpriteLicense.update({where:{accountId:l.accountId},data:{expiresAt:new Date(0)}})
    await expect(service.authenticate(result.deviceToken)).rejects.toThrow()
    await prisma.taskSpriteDevice.updateMany({where:{userId:l.accountId},data:{expiresAt:new Date(0)}})
    expect(await service.list(l.accountId)).toHaveLength(1)
    const identity=await service.authenticate(result.deviceToken,true)
    expect(await service.resolveAccount(u,true)).toBe(l.accountId)
    await service.revoke(identity.userId,identity.deviceId)
    await expect(service.authenticate(result.deviceToken,true)).rejects.toThrow()
  })
  it('checks expected workspace before touching slots, frees revoked slots, and fences expired access',async()=>{
    const l=await license(), other=await license(), u=await user()
    await expect(activate(l.code,randomUUID(),{expectedAccountId:other.accountId})).rejects.toThrow()
    expect(await prisma.taskSpriteDevice.count({where:{userId:l.accountId}})).toBe(0)
    const result=await activate(l.code), identity=await service.authenticate(result.deviceToken)
    await expect(service.revoke(other.accountId,identity.deviceId)).rejects.toThrow()
    await service.revoke(l.accountId,identity.deviceId)
    await expect(service.authenticate(result.deviceToken)).rejects.toThrow()
    expect((await activate(l.code)).license.devicesUsed).toBe(1)
    await service.claim(u,{code:l.code})
    await prisma.taskSpriteLicense.update({where:{accountId:l.accountId},data:{expiresAt:new Date(0)}})
    expect(await service.current(u)).toMatchObject({accountId:l.accountId})
    await expect(service.resolveAccount(u)).rejects.toThrow()
  })
  it('starts pending validity only once when desktop activation and WeChat claim race',async()=>{
    const l=await license({expiresAt:null}),u=await user(),started=Date.now()
    const [desktop,mobile]=await Promise.all([activate(l.code),service.claim(u,{code:l.code})])
    expect(desktop.license.expiresAt).toBe(mobile.expiresAt)
    const row=await prisma.taskSpriteLicense.findUniqueOrThrow({where:{accountId:l.accountId}})
    expect(row.activatedAt!.getTime()).toBeGreaterThanOrEqual(started)
    expect(row.expiresAt!.getTime()-row.activatedAt!.getTime()).toBe(365*86400000)
    const again=await activate(l.code)
    expect(again.license.expiresAt).toBe(mobile.expiresAt)
  })
  it('does not start an unused code on workspace mismatch or after disable',async()=>{
    const l=await license({expiresAt:null})
    await expect(activate(l.code,randomUUID(),{expectedAccountId:randomUUID()})).rejects.toThrow()
    expect((await prisma.taskSpriteLicense.findUniqueOrThrow({where:{accountId:l.accountId}})).expiresAt).toBeNull()
    await prisma.taskSpriteLicense.update({where:{accountId:l.accountId},data:{revokedAt:new Date()}})
    await expect(service.claim(await user(),{code:l.code})).rejects.toThrow()
    expect((await prisma.taskSpriteLicense.findUniqueOrThrow({where:{accountId:l.accountId}})).expiresAt).toBeNull()
  })

})

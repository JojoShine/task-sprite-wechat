import { deviceDisplayName } from './device-name.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { generateLicenseCode, openLicenseCode, sealLicenseCode } from './license-code.js'
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common'
import type { SpriteLicenseStatus, SpriteLicenseActivation, SpriteLicenseReceipt, SpriteDevice } from '@template/contracts'
import { Prisma, type PrismaClient, type TaskSpriteLicense } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { hashToken } from '../../auth/session.service.js'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function body(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) throw new BadRequestException('Invalid license request')
  return input as Record<string, unknown>
}
function codeHash(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128) throw new BadRequestException('Invalid authorization code')
  const normalized = value.toUpperCase().replace(/[\s-]/g, '')
  if (!/^TS[A-HJ-NP-Z2-9]{24}$/.test(normalized)) throw new BadRequestException('Invalid authorization code')
  return hashToken(normalized)
}
function active(license: TaskSpriteLicense): void {
  if (license.revokedAt || !license.expiresAt || license.expiresAt <= new Date()) throw new ForbiddenException('License expired or revoked')
}
@Injectable()
export class TaskDeviceService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  private async status(license: TaskSpriteLicense, db: Prisma.TransactionClient = this.prisma): Promise<SpriteLicenseStatus> {
    return { accountId: license.accountId, codeHint: license.codeHint, expiresAt: license.expiresAt!.toISOString(), deviceLimit: license.deviceLimit,
      devicesUsed: await db.taskSpriteDevice.count({where:{licenseId:license.id,revokedAt:null,expiresAt:{gt:new Date()}}}) }
  }
  private async start(license: TaskSpriteLicense, db: Prisma.TransactionClient): Promise<TaskSpriteLicense> {
    if (license.revokedAt) throw new ForbiddenException('License expired or revoked')
    if (license.expiresAt) { active(license); return license }
    const now=new Date()
    return db.taskSpriteLicense.update({where:{id:license.id},data:{activatedAt:now,expiresAt:new Date(now.getTime()+license.durationDays*86400000)}})
  }
  async activate(input: unknown): Promise<SpriteLicenseActivation> {
    const value=body(input,['code','installationId','deviceName','expectedAccountId']), hash=codeHash(value.code)
    if (typeof value.installationId !== 'string' || !uuid.test(value.installationId) || typeof value.deviceName !== 'string' || !value.deviceName.trim() || value.deviceName.length>80 || (value.expectedAccountId!==undefined && (typeof value.expectedAccountId!=='string'||!uuid.test(value.expectedAccountId)))) throw new BadRequestException('Invalid device details')
    const installationId=value.installationId, name=value.deviceName.trim(), expected=value.expectedAccountId
    return this.prisma.$transaction(async tx=>{
      // Serialize allocation across every API process, including repeat activations.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM task_sprite_licenses WHERE code_hash = ${hash} FOR UPDATE`)
      let license=await tx.taskSpriteLicense.findUnique({where:{codeHash:hash}})
      if(!license) throw new ForbiddenException('Invalid authorization code')
      if(expected && expected!==license.accountId) throw new ConflictException('Workspace differs from local synchronization account')
      license=await this.start(license,tx)
      const existing=await tx.taskSpriteDevice.findUnique({where:{licenseId_installationId:{licenseId:license.id,installationId}}})
      const current=await this.status(license,tx)
      if((!existing || existing.revokedAt || existing.expiresAt<=new Date()) && current.devicesUsed>=license.deviceLimit) throw new ConflictException('Desktop installation limit reached')
      const deviceToken='tsd_'+randomBytes(32).toString('base64url')
      const data={tokenHash:hashToken(deviceToken),name,expiresAt:license.expiresAt!,revokedAt:null}
      await tx.taskSpriteDevice.upsert({where:{licenseId_installationId:{licenseId:license.id,installationId}},create:{userId:license.accountId,licenseId:license.id,installationId,...data},update:data})
      return {accountId:license.accountId,deviceToken,license:await this.status(license,tx)}
    })
  }
  async issue(userId: string): Promise<SpriteLicenseReceipt> {
    return this.prisma.$transaction(async tx => {
      // Serialize issuance with both repeated requests and existing-code activation.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`)
      const member = await tx.taskSpriteMembership.findUnique({ where: { userId }, include: { license: true } })
      if (member) {
        const { license } = member
        const code = license.codeCiphertext ? openLicenseCode(license.codeCiphertext, license.id) : null
        return { code, license: await this.status(license, tx) }
      }
      const id = randomUUID(), accountId = randomUUID(), code = generateLicenseCode()
      await tx.taskSpriteAccount.create({ data: { userId: accountId } })
      const license = await tx.taskSpriteLicense.create({ data: {
        id, accountId, codeHash: codeHash(code), codeHint: code.slice(-4),
        codeCiphertext: sealLicenseCode(code, id), batchLabel: '小程序自助领取'
      } })
      const activated = await this.start(license, tx)
      await tx.taskSpriteMembership.create({ data: { userId, licenseId: id } })
      return { code, license: await this.status(activated, tx) }
    })
  }
  async claim(userId:string,input:unknown):Promise<SpriteLicenseStatus> {
    const hash=codeHash(body(input,['code']).code)
    return this.prisma.$transaction(async tx=>{
      await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`)
      await tx.$queryRaw(Prisma.sql`SELECT id FROM task_sprite_licenses WHERE code_hash = ${hash} FOR UPDATE`)
      let license=await tx.taskSpriteLicense.findUnique({where:{codeHash:hash}})
      if(!license) throw new ForbiddenException('Invalid authorization code')
      license=await this.start(license,tx)
      await tx.taskSpriteMembership.upsert({where:{userId},create:{userId,licenseId:license.id},update:{licenseId:license.id}})
      return this.status(license,tx)
    })
  }
  async current(userId:string):Promise<SpriteLicenseStatus|null> {
    const member=await this.prisma.taskSpriteMembership.findUnique({where:{userId},include:{license:true}})
    return member ? this.status(member.license) : null
  }
  async resolveAccount(userId:string, allowInactive=false):Promise<string> {
    const member=await this.prisma.taskSpriteMembership.findUnique({where:{userId},include:{license:true}})
    if(!member) throw new ForbiddenException('Authorization code required')
    if(!allowInactive)active(member.license);return member.license.accountId
  }
  async authenticate(token:string, allowInactive=false):Promise<{userId:string;deviceId:string}> {
    if(!/^tsd_[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException('Invalid device session')
    const device=await this.prisma.taskSpriteDevice.findUnique({where:{tokenHash:hashToken(token)},include:{license:true}})
    if(!device || device.revokedAt || !device.license) throw new UnauthorizedException('Invalid device session')
    if(!allowInactive)active(device.license)
    if(!allowInactive && device.expiresAt<=new Date()) throw new UnauthorizedException('Invalid device session')
    return {userId:device.userId,deviceId:device.id}
  }
  async deviceStatus(accountId:string,deviceId?:string,input:unknown={}):Promise<SpriteLicenseStatus> {
    const license=await this.prisma.taskSpriteLicense.findUnique({where:{accountId}})
    if(!license) throw new ForbiddenException('Authorization code required')
    active(license)
    const value=body(input,['platform','installationId'])
    if(value.platform!==undefined || value.installationId!==undefined){
      if(!deviceId || !['windows','macos'].includes(String(value.platform)) || typeof value.installationId!=='string' || !uuid.test(value.installationId)) throw new BadRequestException('Invalid device platform')
      const updated=await this.prisma.taskSpriteDevice.updateMany({where:{id:deviceId,userId:accountId,installationId:value.installationId,revokedAt:null},data:{name:deviceDisplayName(value.platform==='windows'?'Windows':'Mac',value.installationId)}})
      if(updated.count!==1)throw new BadRequestException('Device installation differs')
    }
    return this.status(license)
  }
  async list(userId:string):Promise<SpriteDevice[]> {
    const rows=await this.prisma.taskSpriteDevice.findMany({where:{userId,licenseId:{not:null},revokedAt:null},orderBy:[{createdAt:'desc'},{id:'asc'}],select:{id:true,name:true,installationId:true,createdAt:true,expiresAt:true}})
    return rows.map(({installationId,...row})=>({...row,name:deviceDisplayName(row.name,installationId ?? row.id),createdAt:row.createdAt.toISOString(),expiresAt:row.expiresAt.toISOString()}))
  }
  async revoke(userId:string,id:string):Promise<{revoked:true}> {
    if(!uuid.test(id)) throw new NotFoundException()
    const result=await this.prisma.taskSpriteDevice.updateMany({where:{id,userId,revokedAt:null},data:{revokedAt:new Date()}})
    if(result.count!==1) throw new NotFoundException()
    return {revoked:true}
  }
}

import { randomBytes } from 'node:crypto'
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common'
import type { ReportShareRequest } from '@template/contracts'
import type { PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { AccessGuard } from '../../auth/access.guard.js'
import { hashToken } from '../../auth/session.service.js'
import { TaskDeviceService } from './task-device.service.js'
import type { SpriteRequest } from './task-sync.guard.js'

function metric(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647)
}

export function parseShare(body: unknown): ReportShareRequest {
  if (!body || typeof body !== 'object' || Object.keys(body).some(k => !['title','content','completed','seconds','days'].includes(k))) {
    throw new BadRequestException('Invalid report')
  }
  const { title, content, completed, seconds, days } = body as Record<string,unknown>
  if (typeof title !== 'string' || !title.trim() || title.length > 64 || /[\r\n\0]/.test(title) ||
      typeof content !== 'string' || !content.trim() || content.length > 50000 || content.includes('\0') ||
      !metric(completed) || !metric(seconds) || !(days === null || days === 1 || days === 7 || days === 30)) {
    throw new BadRequestException('Invalid report')
  }
  return {title:title.trim(), content, completed, seconds, days}
}

const active = () => ({OR:[{expiresAt:null},{expiresAt:{gt:new Date()}}]})

@Controller('task-sprite/report-shares')
export class TaskReportShareController {
  constructor(@Inject(PRISMA) private readonly db: PrismaClient, @Inject(TaskDeviceService) private readonly devices: TaskDeviceService) {}

  @Post() @UseGuards(AccessGuard) @Header('Cache-Control','no-store')
  async create(@Req() request: SpriteRequest, @Body() body: unknown) {
    const { days, ...snapshot } = parseShare(body)
    const accountId = await this.devices.resolveAccount(request.userId)
    if (request.headers['x-task-sprite-account'] !== accountId) throw new ForbiddenException('Synchronization account changed')
    const token = randomBytes(32).toString('base64url')
    const expiresAt = days === null ? null : new Date(Date.now()+days*86400000)
    await this.db.taskSpriteReportShare.deleteMany({where:{expiresAt:{lte:new Date()}}})
    await this.db.taskSpriteReportShare.create({
      data:{...snapshot, accountId, creatorId:request.userId, expiresAt, tokenHash:hashToken(token)}
    })
    return {token, expiresAt}
  }

  // Keep the bearer secret out of HTTP URLs and access logs.
  @Post('read') @HttpCode(200) @Header('Cache-Control','no-store')
  async read(@Body('token') token: unknown) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new NotFoundException()
    const report = await this.db.taskSpriteReportShare.findFirst({
      where:{tokenHash:hashToken(token), ...active()},
      select:{title:true, content:true, completed:true, seconds:true, expiresAt:true}
    })
    if (!report) throw new NotFoundException()
    return report
  }

  // The original sender can still stop sharing after switching or losing a license.
  @Get() @UseGuards(AccessGuard) @Header('Cache-Control','no-store')
  list(@Req() request: SpriteRequest) {
    return this.db.taskSpriteReportShare.findMany({
      where:{creatorId:request.userId,...active()}, orderBy:{createdAt:'desc'},
      select:{id:true,title:true,createdAt:true,expiresAt:true}
    })
  }

  @Delete(':id') @UseGuards(AccessGuard) @HttpCode(204)
  async revoke(@Req() request: SpriteRequest, @Param('id') id: string) {
    if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) throw new NotFoundException()
    const {count} = await this.db.taskSpriteReportShare.deleteMany({where:{id,creatorId:request.userId}})
    if (!count) throw new NotFoundException()
  }
}

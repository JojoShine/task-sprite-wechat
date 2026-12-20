import { TaskChangesService } from './task-changes.service.js'
import { Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common'
import { AccessGuard, type AuthenticatedRequest } from '../../auth/access.guard.js'
import { TaskSyncGuard, TaskDeviceRevokeGuard, type SpriteRequest } from './task-sync.guard.js'
import { TaskSyncService } from './task-sync.service.js'
import { TaskDeviceService } from './task-device.service.js'
import { TaskBreakdownService } from './task-breakdown.service.js'
import { TaskPetService } from './task-pet.service.js'
import { TaskReportEmailService, validateReportEmailInput } from './task-report-email.service.js'
@Controller('task-sprite')
export class TaskSpriteController {
  constructor(private readonly tasks: TaskSyncService, private readonly changes: TaskChangesService, private readonly devices: TaskDeviceService,private readonly breakdown:TaskBreakdownService, private readonly pets: TaskPetService, private readonly reportEmails: TaskReportEmailService) {}
  private async petAccount(request: SpriteRequest) {
    const account = await this.devices.resolveAccount(request.userId)
    if (request.headers['x-task-sprite-account'] !== account) throw new ForbiddenException('Synchronization account changed')
    return account
  }
  private async reportEmailAccount(request: SpriteRequest, allowInactive = false) {
    const account = await this.devices.resolveAccount(request.userId, allowInactive)
    const expected = request.headers['x-task-sprite-account']
    if (expected && expected !== account) throw new ForbiddenException('Synchronization account changed')
    return account
  }
  @Get('report-email') @UseGuards(AccessGuard)
  async getReportEmail(@Req() request: SpriteRequest) {
    return this.reportEmails.getSettings(await this.reportEmailAccount(request, true))
  }
  @Patch('report-email') @UseGuards(AccessGuard)
  async updateReportEmail(@Req() request: SpriteRequest, @Body() body: unknown) {
    const parsed = validateReportEmailInput(body)
    return this.reportEmails.updateSettings(await this.reportEmailAccount(request, parsed.reportEmail === null), parsed)
  }
  @Get('pet') @UseGuards(AccessGuard)
  async currentPet(@Req() request: SpriteRequest) {
    return this.pets.current(await this.petAccount(request), request.userId)
  }
  @Post('pet/generate') @UseGuards(AccessGuard)
  async generatePet(@Req() request: SpriteRequest, @Body() body: unknown) {
    return this.pets.start(await this.petAccount(request), request.userId, body)
  }
  @Get('pet/generation/:id') @UseGuards(AccessGuard)
  async petGeneration(@Req() request: SpriteRequest, @Param('id') id: string) {
    return this.pets.job(await this.petAccount(request), request.userId, id)
  }
  @Delete('pet/generation/:id') @UseGuards(AccessGuard)
  async discardPetGeneration(@Req() request: SpriteRequest, @Param('id') id: string) {
    return this.pets.remove(await this.petAccount(request), request.userId, id, true)
  }
  @Patch('pet/:id/name') @UseGuards(AccessGuard)
  async renamePet(@Req() request: SpriteRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.pets.rename(await this.petAccount(request), request.userId, id, body)
  }
  @Delete('pet/:id') @UseGuards(AccessGuard)
  async removePet(@Req() request: SpriteRequest, @Param('id') id: string) {
    return this.pets.remove(await this.petAccount(request), request.userId, id, false)
  }
  @Post('pet/rotate') @UseGuards(AccessGuard)
  async rotatePet(@Req() request: SpriteRequest) {
    return this.pets.rotate(await this.petAccount(request), request.userId)
  }
  @Post('pet/select') @UseGuards(AccessGuard)
  async selectPet(@Req() request: SpriteRequest, @Body() body: unknown) {
    return this.pets.select(await this.petAccount(request), request.userId, body)
  }
  @Post('decompose') @HttpCode(200) @UseGuards(TaskSyncGuard)
  decompose(@Req() request:SpriteRequest,@Body() body:unknown){const account=request.headers['x-task-sprite-account'];if(account&&account!==request.userId)throw new ForbiddenException('Synchronization account changed');return this.breakdown.create(body)}
  @Post('changes/wait') @HttpCode(200) @UseGuards(TaskSyncGuard)
  async wait(@Req() request: SpriteRequest, @Body() body: unknown, @Res({passthrough:true}) response: {on(event: string, listener: () => void): void; off(event: string, listener: () => void): void}) {
    const account = request.headers['x-task-sprite-account']
    if (account && account !== request.userId) throw new ForbiddenException('Synchronization account changed')
    const controller = new AbortController()
    const close = () => controller.abort()
    response.on('close', close)
    try { return await this.changes.wait(request.userId, body, controller.signal) }
    finally { response.off('close', close) }
  }
  @Post('sync') @HttpCode(200) @UseGuards(TaskSyncGuard)
  sync(@Req() request: SpriteRequest,@Body() body: unknown) { const account=request.headers['x-task-sprite-account'];if(account && account!==request.userId)throw new ForbiddenException('Synchronization account changed');return this.tasks.sync(request.userId,body) }
  @Post('licenses/activate') @HttpCode(200)
  activate(@Body() body: unknown) { return this.devices.activate(body) }
  @Post('licenses/claim') @HttpCode(200) @UseGuards(AccessGuard)
  claim(@Req() request: AuthenticatedRequest,@Body() body:unknown) { return this.devices.claim(request.userId,body) }
  @Post('licenses/issue') @HttpCode(200) @Header('Cache-Control', 'no-store') @UseGuards(AccessGuard)
  issue(@Req() request: AuthenticatedRequest) { return this.devices.issue(request.userId) }
  @Get('licenses/current') @UseGuards(AccessGuard)
  async current(@Req() request: AuthenticatedRequest,@Res() response: {json(value: unknown): void}) { response.json(await this.devices.current(request.userId)) }
  @Post('licenses/status') @HttpCode(200) @UseGuards(TaskSyncGuard)
  licenseStatus(@Req() request: SpriteRequest,@Body() body:unknown) { if(!request.deviceId)throw new ForbiddenException('Device session required');return this.devices.deviceStatus(request.userId,request.deviceId,body) }
  @Get('devices') @UseGuards(AccessGuard)
  devicesList(@Req() request: AuthenticatedRequest) { return this.devices.resolveAccount(request.userId,true).then(account=>this.devices.list(account)) }
  @Delete('devices/:id') @UseGuards(AccessGuard)
  revokeDevice(@Req() request: AuthenticatedRequest,@Param('id') id: string) { return this.devices.resolveAccount(request.userId,true).then(account=>this.devices.revoke(account,id)) }
  @Post('device-session/revoke') @HttpCode(200) @UseGuards(TaskDeviceRevokeGuard)
  revokeSession(@Req() request: SpriteRequest) { if(!request.deviceId)throw new ForbiddenException('Device session required');return this.devices.revoke(request.userId,request.deviceId) }
}

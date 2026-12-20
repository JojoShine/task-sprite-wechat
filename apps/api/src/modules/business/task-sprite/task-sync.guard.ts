import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { AccessGuard, type AuthenticatedRequest } from '../../auth/access.guard.js'
import { TaskDeviceService } from './task-device.service.js'
export interface SpriteRequest extends AuthenticatedRequest { deviceId?: string; headers: AuthenticatedRequest['headers'] & { 'x-task-sprite-account'?: string } }
@Injectable()
export class TaskSyncGuard implements CanActivate {
  constructor(private readonly access: AccessGuard, private readonly devices: TaskDeviceService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request=context.switchToHttp().getRequest<SpriteRequest>()
    const token=request.headers.authorization?.match(/^Bearer (.+)$/)?.[1]||''
    if (!token.startsWith('tsd_')) { await this.access.canActivate(context); request.userId=await this.devices.resolveAccount(request.userId); return true }
    const device=await this.devices.authenticate(token);request.userId=device.userId;request.deviceId=device.deviceId;return true
  }
}

@Injectable()
export class TaskDeviceRevokeGuard implements CanActivate {
  constructor(private readonly devices: TaskDeviceService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request=context.switchToHttp().getRequest<SpriteRequest>()
    const token=request.headers.authorization?.match(/^Bearer (.+)$/)?.[1]||''
    const device=await this.devices.authenticate(token,true)
    request.userId=device.userId;request.deviceId=device.deviceId;return true
  }
}

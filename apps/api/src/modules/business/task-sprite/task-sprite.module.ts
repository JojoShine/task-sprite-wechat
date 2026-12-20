import { TaskReportShareController } from "./task-report-share.controller.js"
import { LicenseAdminController } from './license-admin.controller.js'
import { LicenseAdminAuth } from './license-admin-auth.js'
import { LicenseAdminService } from './license-admin.service.js'
import { TaskChangesService } from './task-changes.service.js'
import { Module } from '@nestjs/common'
import { FilesModule } from '../../files/files.module.js'
import { TaskPetService } from './task-pet.service.js'
import { AuthModule } from '../../auth/auth.module.js'
import { AccessGuard } from '../../auth/access.guard.js'
import { TaskSpriteController } from './task-sprite.controller.js'
import { TaskSyncService } from './task-sync.service.js'
import { TaskDeviceService } from './task-device.service.js'
import { TaskSyncGuard, TaskDeviceRevokeGuard } from './task-sync.guard.js'
import { TaskBreakdownService } from './task-breakdown.service.js'
import { TaskReportEmailService } from './task-report-email.service.js'
import { TaskReportSchedulerService } from './task-report-scheduler.service.js'
import { createReportMailTransportFromEnv, TASK_SPRITE_MAIL_TRANSPORT } from './task-report-mailer.js'
import { LibraryStorageService } from './library/library-storage.service.js'
import { LibraryStorageConfigService } from './library/library-storage-config.service.js'
import { LibraryPreviewService } from './library/library-preview.service.js'
import { TaskSpriteLibraryService } from './library/task-library.service.js'
import {
  TaskSpriteLibraryController,
  TaskSpriteLibrarySandboxController,
  TaskSpritePublicDeliveryController
} from './library/task-library.controller.js'
@Module({imports:[AuthModule,FilesModule],controllers:[TaskSpriteController,TaskReportShareController,LicenseAdminController,TaskSpriteLibraryController,TaskSpriteLibrarySandboxController,TaskSpritePublicDeliveryController],providers:[TaskPetService,LicenseAdminAuth,LicenseAdminService,TaskChangesService,TaskBreakdownService,TaskSyncService,TaskDeviceService,TaskSyncGuard,TaskDeviceRevokeGuard,AccessGuard,{provide:TASK_SPRITE_MAIL_TRANSPORT,useFactory:()=>createReportMailTransportFromEnv(process.env)},TaskReportEmailService,TaskReportSchedulerService,LibraryStorageService,LibraryStorageConfigService,LibraryPreviewService,TaskSpriteLibraryService]})
export class TaskSpriteModule {}

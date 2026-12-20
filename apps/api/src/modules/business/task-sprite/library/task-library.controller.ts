import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards
} from '@nestjs/common'
import type {
  CompleteLibraryUploadResponse,
  InitLibraryUploadResponse,
  LibraryArtifactDetail,
  LibraryArtifactsListResponse,
  LibraryDeliveriesListResponse,
  LibraryDeliverySummary,
  LibraryStorageConfigResponse,
  LibraryTag,
  LibraryVersionSummary,
  PublicLibraryDeliveryResponse,
  RestoreLibraryVersionResponse,
  TestLibraryStorageConfigResponse
} from '@template/contracts'
import { TaskSyncGuard, type SpriteRequest } from '../task-sync.guard.js'
import { LibraryStorageConfigService } from './library-storage-config.service.js'
import {
  buildContentDisposition,
  buildLibrarySandboxCsp,
  HTML_SANDBOX_CSP,
  MAX_BUNDLE_TOTAL_BYTES,
  MAX_SINGLE_FILE_BYTES,
  SVG_SANDBOX_CSP
} from './library-types.js'
import { TaskSpriteLibraryService } from './task-library.service.js'

interface BinaryHttpResponse {
  setHeader(name: string, value: string | number): unknown
  json(body: unknown): unknown
  send(body: Buffer): unknown
}

type BinarySpriteRequest = SpriteRequest & {
  body?: unknown
  rawBody?: Buffer
  readableEnded?: boolean
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown
  pause?: () => unknown
  destroy?: () => unknown
}

function resolveWildcardPath(raw: string | string[] | undefined): string {
  if (Array.isArray(raw)) {
    return raw.join('/')
  }
  return typeof raw === 'string' ? raw : ''
}

async function readRequestBuffer(request: BinarySpriteRequest, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(request.body)) {
    if (request.body.length > maxBytes) {
      throw new BadRequestException(`Upload body exceeds maximum size (${maxBytes} bytes)`)
    }
    return request.body
  }
  if (request.body instanceof Uint8Array) {
    const buf = Buffer.from(request.body)
    if (buf.length > maxBytes) {
      throw new BadRequestException(`Upload body exceeds maximum size (${maxBytes} bytes)`)
    }
    return buf
  }
  if (Buffer.isBuffer(request.rawBody)) {
    if (request.rawBody.length > maxBytes) {
      throw new BadRequestException(`Upload body exceeds maximum size (${maxBytes} bytes)`)
    }
    return request.rawBody
  }
  if (typeof request.body === 'string') {
    const buf = Buffer.from(request.body, 'utf8')
    if (buf.length > maxBytes) {
      throw new BadRequestException(`Upload body exceeds maximum size (${maxBytes} bytes)`)
    }
    return buf
  }
  if (request.readableEnded) {
    if (request.body && typeof request.body === 'object' && Object.keys(request.body as Record<string, unknown>).length > 0) {
      const buf = Buffer.from(JSON.stringify(request.body), 'utf8')
      if (buf.length > maxBytes) {
        throw new BadRequestException(`Upload body exceeds maximum size (${maxBytes} bytes)`)
      }
      return buf
    }
    return Buffer.alloc(0)
  }
  if (typeof request.on !== 'function') {
    return Buffer.alloc(0)
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      request.pause?.()
      reject(err)
    }

    request.on!('data', (chunk: unknown) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array | string)
      totalBytes += buf.length
      if (totalBytes > maxBytes) {
        fail(new BadRequestException(`Upload body exceeds maximum size (${maxBytes} bytes)`))
        return
      }
      chunks.push(buf)
    })

    request.on!('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks, totalBytes))
    })

    request.on!('error', (error: unknown) => {
      fail(error instanceof Error ? error : new BadRequestException('Failed to read upload body'))
    })
  })
}

@Controller('task-sprite/library')
@UseGuards(TaskSyncGuard)
export class TaskSpriteLibraryController {
  constructor(
    private readonly library: TaskSpriteLibraryService,
    private readonly storageConfig: LibraryStorageConfigService
  ) {}

  private resolveAccount(request: SpriteRequest): string {
    const account = request.headers['x-task-sprite-account']
    if (account && account !== request.userId) {
      throw new ForbiddenException('Synchronization account changed')
    }
    return request.userId
  }

  @Get('storage-config')
  getStorageConfig(@Req() request: SpriteRequest): Promise<LibraryStorageConfigResponse> {
    return this.storageConfig.getConfig(this.resolveAccount(request))
  }

  @Put('storage-config')
  updateStorageConfig(
    @Req() request: SpriteRequest,
    @Body() body: unknown
  ): Promise<LibraryStorageConfigResponse> {
    return this.storageConfig.updateConfig(this.resolveAccount(request), body)
  }

  @Post('storage-config/test')
  testStorageConfig(
    @Req() request: SpriteRequest,
    @Body() body: unknown
  ): Promise<TestLibraryStorageConfigResponse> {
    return this.storageConfig.testConnection(this.resolveAccount(request), body)
  }

  @Delete('storage-config')
  deleteStorageConfig(@Req() request: SpriteRequest): Promise<LibraryStorageConfigResponse> {
    return this.storageConfig.deleteConfig(this.resolveAccount(request))
  }

  @Get('tags')
  listTags(@Req() request: SpriteRequest): Promise<{ tags: LibraryTag[] }> {
    return this.library.listTags(this.resolveAccount(request))
  }

  @Post('tags')
  createTag(@Req() request: SpriteRequest, @Body() body: unknown): Promise<LibraryTag> {
    return this.library.createTag(this.resolveAccount(request), body)
  }

  @Patch('tags/:tagId')
  renameTag(
    @Req() request: SpriteRequest,
    @Param('tagId') tagId: string,
    @Body() body: unknown
  ): Promise<LibraryTag> {
    return this.library.renameTag(this.resolveAccount(request), tagId, body)
  }

  @Delete('tags/:tagId')
  deleteTag(
    @Req() request: SpriteRequest,
    @Param('tagId') tagId: string
  ): Promise<{ deleted: true; id: string }> {
    return this.library.deleteTag(this.resolveAccount(request), tagId)
  }

  @Get('artifacts')
  listArtifacts(
    @Req() request: SpriteRequest,
    @Query('projectTag') projectTag?: string,
    @Query('tagId') tagId?: string,
    @Query('taskId') taskId?: string,
    @Query('q') q?: string
  ): Promise<LibraryArtifactsListResponse> {
    const accountId = this.resolveAccount(request)
    return this.library.listArtifacts(accountId, {
      projectTag,
      tagId,
      taskId,
      q
    })
  }

  @Get('artifacts/:artifactId')
  getArtifact(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string
  ): Promise<LibraryArtifactDetail> {
    return this.library.getArtifact(this.resolveAccount(request), artifactId)
  }

  @Patch('artifacts/:artifactId')
  updateArtifact(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string,
    @Body() body: unknown
  ): Promise<LibraryArtifactDetail> {
    return this.library.updateArtifact(this.resolveAccount(request), artifactId, body)
  }

  @Delete('artifacts/:artifactId')
  deleteArtifact(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string
  ): Promise<{ deleted: true; id: string; deletedAt: string }> {
    return this.library.deleteArtifact(this.resolveAccount(request), artifactId)
  }

  @Post('uploads/init')
  initUpload(
    @Req() request: SpriteRequest,
    @Body() body: unknown
  ): Promise<InitLibraryUploadResponse> {
    return this.library.initUpload(this.resolveAccount(request), body)
  }

  @Put('uploads/:versionId/content')
  async uploadVersionContent(
    @Req() request: SpriteRequest,
    @Param('versionId') versionId: string
  ): Promise<{ versionId: string; sizeBytes: number; sha256: string }> {
    const accountId = this.resolveAccount(request)
    const buffer = await readRequestBuffer(request as BinarySpriteRequest, MAX_SINGLE_FILE_BYTES)
    return this.library.uploadVersionContent(accountId, versionId, buffer)
  }

  @Put('uploads/:versionId/assets/*assetPath')
  async uploadVersionAsset(
    @Req() request: SpriteRequest,
    @Param('versionId') versionId: string,
    @Param('assetPath') assetPath: string | string[]
  ): Promise<{ versionId: string; path: string; sizeBytes: number }> {
    const accountId = this.resolveAccount(request)
    const relativePath = resolveWildcardPath(assetPath)
    const buffer = await readRequestBuffer(request as BinarySpriteRequest, MAX_BUNDLE_TOTAL_BYTES)
    return this.library.uploadVersionAsset(accountId, versionId, relativePath, buffer)
  }

  @Post('uploads/:versionId/complete')
  completeUpload(
    @Req() request: SpriteRequest,
    @Param('versionId') versionId: string,
    @Body() body: unknown
  ): Promise<CompleteLibraryUploadResponse> {
    return this.library.completeUpload(this.resolveAccount(request), versionId, body)
  }

  @Post('uploads/:versionId/abort')
  abortUpload(
    @Req() request: SpriteRequest,
    @Param('versionId') versionId: string
  ): Promise<{ aborted: true; versionId: string; artifactId: string }> {
    return this.library.abortUpload(this.resolveAccount(request), versionId)
  }

  @Get('artifacts/:artifactId/versions/:versionId/original')
  async downloadOriginal(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string,
    @Param('versionId') versionId: string,
    @Res() response: BinaryHttpResponse
  ): Promise<void> {
    const accountId = this.resolveAccount(request)
    const file = await this.library.downloadOriginal(accountId, artifactId, versionId)
    response.setHeader('Content-Type', file.mimeType)
    response.setHeader('Content-Length', file.sizeBytes)
    response.setHeader('Content-Disposition', buildContentDisposition('attachment', file.fileName))
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, no-store')
    if (file.isSvg) {
      response.setHeader('Content-Security-Policy', SVG_SANDBOX_CSP)
    }
    response.send(file.buffer)
  }

  @Get('artifacts/:artifactId/versions/:versionId/preview')
  async getVersionPreview(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string,
    @Param('versionId') versionId: string,
    @Res() response: BinaryHttpResponse,
    @Query('meta') meta?: string,
    @Query('mode') mode?: string
  ): Promise<void> {
    const accountId = this.resolveAccount(request)
    const preview = await this.library.getVersionPreview(accountId, artifactId, versionId, {
      meta: meta === '1' || meta === 'true',
      mode
    })
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, no-store')
    if (preview.type === 'json') {
      response.json(preview.payload)
      return
    }
    response.setHeader('Content-Type', preview.mimeType)
    response.setHeader('Content-Length', preview.sizeBytes)
    response.setHeader('Content-Disposition', buildContentDisposition('inline', preview.fileName))
    if (preview.isSvg) {
      response.setHeader('Content-Security-Policy', SVG_SANDBOX_CSP)
    }
    response.send(preview.buffer)
  }

  @Post('artifacts/:artifactId/versions/:versionId/retry-preview')
  retryPreview(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string,
    @Param('versionId') versionId: string
  ): Promise<LibraryVersionSummary> {
    return this.library.retryPreview(this.resolveAccount(request), artifactId, versionId)
  }

  @Post('artifacts/:artifactId/versions/:versionId/restore')
  restoreVersion(
    @Req() request: SpriteRequest,
    @Param('artifactId') artifactId: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown
  ): Promise<RestoreLibraryVersionResponse> {
    return this.library.restoreVersion(this.resolveAccount(request), artifactId, versionId, body)
  }

  @Get('deliveries')
  listDeliveries(@Req() request: SpriteRequest): Promise<LibraryDeliveriesListResponse> {
    return this.library.listDeliveries(this.resolveAccount(request))
  }

  @Post('deliveries')
  createDelivery(
    @Req() request: SpriteRequest,
    @Body() body: unknown
  ): Promise<LibraryDeliverySummary> {
    return this.library.createDelivery(this.resolveAccount(request), body)
  }

  @Post('deliveries/:deliveryId/revoke')
  revokeDelivery(
    @Req() request: SpriteRequest,
    @Param('deliveryId') deliveryId: string
  ): Promise<LibraryDeliverySummary> {
    return this.library.revokeDelivery(this.resolveAccount(request), deliveryId)
  }
}

@Controller('task-sprite/library/preview-sandbox')
export class TaskSpriteLibrarySandboxController {
  constructor(private readonly library: TaskSpriteLibraryService) {}

  @Get(':previewToken/bundle/*assetPath')
  async readBundleAsset(
    @Param('previewToken') previewToken: string,
    @Param('assetPath') assetPath: string | string[],
    @Res() response: BinaryHttpResponse
  ): Promise<void> {
    const relativePath = resolveWildcardPath(assetPath)
    const asset = await this.library.readSandboxHtmlAsset(previewToken, relativePath)
    response.setHeader('Content-Type', asset.mimeType)
    response.setHeader('Content-Length', asset.sizeBytes)
    response.setHeader('Content-Security-Policy', buildLibrarySandboxCsp(previewToken, process.env.LIBRARY_PREVIEW_API_BASE_URL))
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'private, no-store')
    response.send(asset.buffer)
  }
}

@Controller('task-sprite/public/deliveries')
export class TaskSpritePublicDeliveryController {
  constructor(private readonly library: TaskSpriteLibraryService) {}

  @Get(':token')
  async getPublicDelivery(
    @Param('token') token: string,
    @Res() response: BinaryHttpResponse
  ): Promise<void> {
    const delivery: PublicLibraryDeliveryResponse = await this.library.getPublicDelivery(token)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, no-store')
    response.json(delivery)
  }

  @Get(':token/items/:itemId/original')
  async downloadPublicItemOriginal(
    @Param('token') token: string,
    @Param('itemId') itemId: string,
    @Res() response: BinaryHttpResponse
  ): Promise<void> {
    const file = await this.library.downloadPublicItemOriginal(token, itemId)
    response.setHeader('Content-Type', file.mimeType)
    response.setHeader('Content-Length', file.sizeBytes)
    response.setHeader('Content-Disposition', buildContentDisposition('attachment', file.fileName))
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, no-store')
    if (file.isSvg) {
      response.setHeader('Content-Security-Policy', SVG_SANDBOX_CSP)
    }
    response.send(file.buffer)
  }

  @Get(':token/items/:itemId/preview')
  async getPublicItemPreview(
    @Param('token') token: string,
    @Param('itemId') itemId: string,
    @Res() response: BinaryHttpResponse,
    @Query('meta') meta?: string,
    @Query('mode') mode?: string
  ): Promise<void> {
    const preview = await this.library.getPublicItemPreview(token, itemId, {
      meta: meta === '1' || meta === 'true',
      mode
    })
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, no-store')
    if (preview.type === 'json') {
      response.json(preview.payload)
      return
    }
    response.setHeader('Content-Type', preview.mimeType)
    response.setHeader('Content-Length', preview.sizeBytes)
    response.setHeader('Content-Disposition', buildContentDisposition('inline', preview.fileName))
    if (preview.isSvg) {
      response.setHeader('Content-Security-Policy', SVG_SANDBOX_CSP)
    }
    response.send(preview.buffer)
  }

  @Get(':token/items/:itemId/bundle/*assetPath')
  async readPublicItemBundleAsset(
    @Param('token') token: string,
    @Param('itemId') itemId: string,
    @Param('assetPath') assetPath: string | string[],
    @Res() response: BinaryHttpResponse
  ): Promise<void> {
    const relativePath = resolveWildcardPath(assetPath)
    const asset = await this.library.readPublicItemHtmlAsset(token, itemId, relativePath)
    response.setHeader('Content-Type', asset.mimeType)
    response.setHeader('Content-Length', asset.sizeBytes)
    response.setHeader('Content-Security-Policy', HTML_SANDBOX_CSP)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'private, no-store')
    response.send(asset.buffer)
  }
}

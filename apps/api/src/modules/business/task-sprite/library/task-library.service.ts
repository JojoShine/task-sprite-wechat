import { createHash, randomBytes } from 'node:crypto'
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException
} from '@nestjs/common'
import {
  DEFAULT_LIBRARY_MAX_FILE_BYTES,
  type CompleteLibraryUploadResponse,
  type InitLibraryUploadResponse,
  type LibraryArtifactDetail,
  type LibraryArtifactKind,
  type LibraryArtifactSummary,
  type LibraryArtifactsListResponse,
  type LibraryDeliveriesListResponse,
  type LibraryDeliveryItemSummary,
  type LibraryDeliveryScopeType,
  type LibraryDeliveryStatus,
  type LibraryDeliverySummary,
  type LibraryDirectUploadTarget,
  type LibraryExcelPreview,
  type LibraryPreviewJsonResponse,
  type LibraryPreviewStatus,
  type LibraryStorageMode,
  type LibraryTag,
  type LibraryUploadMode,
  type LibraryUploadStatus,
  type LibraryVersionSummary,
  type PublicLibraryDeliveryResponse,
  type RestoreLibraryVersionResponse
} from '@template/contracts'
import {
  Prisma,
  type PrismaClient,
  type TaskSpriteLibraryArtifact,
  type TaskSpriteLibraryDelivery,
  type TaskSpriteLibraryDeliveryItem,
  type TaskSpriteLibraryTag,
  type TaskSpriteLibraryVersion
} from '../../../../generated/prisma/client.js'
import { PRISMA } from '../../../../common/database/prisma.provider.js'
import { LibraryPreviewService } from './library-preview.service.js'
import { LibraryStorageConfigService, lockLibraryStorageAccount } from './library-storage-config.service.js'
import { LibraryStorageService, type LibraryStorageDriver } from './library-storage.service.js'
import {
  classifyArtifactKind,
  DEFAULT_UPLOAD_TTL_MS,
  extractExtension,
  guessMimeType,
  MAX_BUNDLE_FILE_COUNT,
  MAX_BUNDLE_TOTAL_BYTES,
  MAX_SINGLE_FILE_BYTES,
  normalizeBundleRelativePath,
  storageSafeFileName,
  verifyPreviewToken
} from './library-types.js'
import {
  assertUuid,
  validateCompleteUploadRequest,
  validateCreateDeliveryRequest,
  validateInitUploadRequest,
  validateRestoreVersionRequest,
  validateTagName,
  validateUpdateArtifactRequest
} from './library-validation.js'
import { readZipBuffer } from './library-zip.js'

type ArtifactWithTags = TaskSpriteLibraryArtifact & {
  tags: Array<{ tag: TaskSpriteLibraryTag }>
}

type DeliveryItemWithVersion = TaskSpriteLibraryDeliveryItem & {
  version: {
    previewStatus: string
    previewError: string | null
    htmlEntryPath: string | null
  }
}

type DeliveryWithItems = TaskSpriteLibraryDelivery & {
  items: DeliveryItemWithVersion[]
}

const PUBLIC_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,128}$/

function encodeBundlePath(entryPath: string): string {
  return entryPath.split('/').map(encodeURIComponent).join('/')
}

function mapDeliveryItemSummary(item: DeliveryItemWithVersion): LibraryDeliveryItemSummary {
  return {
    id: item.id,
    sortOrder: item.sortOrder,
    artifactId: item.artifactId,
    versionId: item.versionId,
    title: item.snapshotTitle,
    description: item.snapshotDescription ?? null,
    projectTag: item.snapshotProjectTag ?? null,
    fileName: item.snapshotFileName,
    kind: item.snapshotKind as LibraryArtifactKind,
    mimeType: item.snapshotMimeType,
    sizeBytes: item.snapshotSizeBytes,
    versionNumber: item.snapshotVersionNumber,
    previewStatus: item.version.previewStatus as LibraryPreviewStatus,
    previewError: item.version.previewError ?? null,
    htmlEntryPath: item.version.htmlEntryPath ?? null
  }
}

function mapDeliverySummary(delivery: DeliveryWithItems): LibraryDeliverySummary {
  return {
    id: delivery.id,
    token: delivery.token,
    title: delivery.title,
    note: delivery.note ?? null,
    scopeType: delivery.scopeType as LibraryDeliveryScopeType,
    projectTag: delivery.projectTag ?? null,
    status: delivery.status as LibraryDeliveryStatus,
    revokedAt: delivery.revokedAt ? delivery.revokedAt.toISOString() : null,
    createdAt: delivery.createdAt.toISOString(),
    updatedAt: delivery.updatedAt.toISOString(),
    publicPath: `/deliveries/${delivery.token}`,
    items: delivery.items.map(mapDeliveryItemSummary)
  }
}

export interface LibraryBinaryResult {
  buffer: Buffer
  fileName: string
  mimeType: string
  sizeBytes: number
  isSvg: boolean
}

export type LibraryPreviewResult =
  | {
      type: 'json'
      payload: LibraryPreviewJsonResponse & { sandboxUrl?: string }
    }
  | ({
      type: 'binary'
    } & LibraryBinaryResult)

export interface LibrarySandboxAssetResult {
  buffer: Buffer
  mimeType: string
  sizeBytes: number
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  )
}

function toPreviewMeta(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

function mapTag(tag: TaskSpriteLibraryTag): LibraryTag {
  return {
    id: tag.id,
    name: tag.name,
    createdAt: tag.createdAt.toISOString(),
    updatedAt: tag.updatedAt.toISOString()
  }
}

function mapVersionSummary(version: TaskSpriteLibraryVersion): LibraryVersionSummary {
  return {
    id: version.id,
    artifactId: version.artifactId,
    versionNumber: version.versionNumber,
    fileName: version.fileName,
    mimeType: version.mimeType,
    kind: version.kind as LibraryArtifactKind,
    sizeBytes: version.sizeBytes,
    sha256: version.sha256,
    uploadStatus: version.uploadStatus as LibraryUploadStatus,
    previewStatus: version.previewStatus as LibraryPreviewStatus,
    previewMimeType: version.previewMimeType ?? null,
    previewMeta: toPreviewMeta(version.previewMeta),
    previewError: version.previewError ?? null,
    htmlEntryPath: version.htmlEntryPath ?? null,
    restoredFromVersionId: version.restoredFromVersionId ?? null,
    note: version.note ?? null,
    createdAt: version.createdAt.toISOString()
  }
}

function mapArtifactSummary(
  row: ArtifactWithTags,
  currentVersion: TaskSpriteLibraryVersion | null
): LibraryArtifactSummary {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    projectTag: row.projectTag ?? null,
    taskId: row.taskId ?? null,
    currentVersionId: row.currentVersionId ?? null,
    currentVersionNumber: row.currentVersionNumber,
    currentVersion: currentVersion ? mapVersionSummary(currentVersion) : null,
    tags: row.tags.map((entry) => mapTag(entry.tag)),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

function deriveDefaultTitle(fileName: string): string {
  const ext = extractExtension(fileName)
  const withoutExt = ext ? fileName.slice(0, fileName.length - ext.length).trim() : fileName.trim()
  const candidate = (withoutExt || fileName.trim()).replace(/[\r\n\0]+/g, ' ').trim()
  return [...candidate].slice(0, 160).join('') || 'Untitled Artifact'
}

function deriveSingleHtmlEntryName(fileName: string): string {
  const ext = extractExtension(fileName)
  if (ext === '.html' || ext === '.htm') {
    try {
      return normalizeBundleRelativePath(fileName)
    } catch {
      return storageSafeFileName(fileName)
    }
  }
  return 'index.html'
}

function selectHtmlEntryPath(paths: readonly string[], preferred?: string | null): string | null {
  const set = new Set(paths)
  if (preferred) {
    return set.has(preferred) ? preferred : null
  }
  if (set.has('index.html')) return 'index.html'
  if (set.has('index.htm')) return 'index.htm'
  const htmlPaths = paths
    .filter((entryPath) => {
      const ext = extractExtension(entryPath)
      return ext === '.html' || ext === '.htm'
    })
    .sort((a, b) => {
      const depthDiff = a.split('/').length - b.split('/').length
      if (depthDiff !== 0) return depthDiff
      const aIsIndex = /(^|\/)index\.html?$/i.test(a) ? 0 : 1
      const bIsIndex = /(^|\/)index\.html?$/i.test(b) ? 0 : 1
      if (aIsIndex !== bIsIndex) return aIsIndex - bIsIndex
      return a.localeCompare(b)
    })
  return htmlPaths[0] ?? null
}

function buildVersionStorageKey(
  accountId: string,
  artifactId: string,
  versionNumber: number,
  fileName: string
): string {
  return `${accountId}/artifacts/${artifactId}/v${versionNumber}/original/${storageSafeFileName(fileName)}`
}

function buildHtmlBundlePrefix(
  accountId: string,
  artifactId: string,
  versionNumber: number
): string {
  return `${accountId}/artifacts/${artifactId}/v${versionNumber}/bundle`
}

function sanitizePreviewError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/[\r\n]+/g, ' ').trim().slice(0, 500) || 'Preview generation failed'
}

@Injectable()
export class TaskSpriteLibraryService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly storage: LibraryStorageService,
    private readonly preview: LibraryPreviewService,
    private readonly storageConfig: LibraryStorageConfigService
  ) {}

  private normalizeStorageProvider(provider: string | null | undefined): LibraryStorageMode {
    return provider === 'custom_oss' ? 'custom_oss' : 'default'
  }

  private async cleanupAbortedUpload(
    driver: LibraryStorageDriver,
    accountId: string,
    version: { id: string; storageKey: string; htmlBundlePrefix: string | null; previewStorageKey: string | null },
    bundlePrefix?: string | null
  ): Promise<void> {
    await driver.deleteObject(version.storageKey).catch(() => undefined)
    const prefixToClean = bundlePrefix ?? version.htmlBundlePrefix
    if (prefixToClean) {
      await driver.deletePrefix(prefixToClean).catch(() => undefined)
    }
    if (version.previewStorageKey) {
      await driver.deleteObject(version.previewStorageKey).catch(() => undefined)
    }
    await this.prisma.taskSpriteLibraryVersion
      .updateMany({
        where: {
          id: version.id,
          accountId,
          uploadStatus: 'uploading'
        },
        data: {
          uploadStatus: 'aborted',
          uploadExpiresAt: null
        }
      })
      .catch(() => undefined)
  }

  private async ensureAccount(accountId: string): Promise<void> {
    await this.prisma.taskSpriteAccount.upsert({
      where: { userId: accountId },
      create: { userId: accountId },
      update: {}
    })
  }

  async listTags(accountId: string): Promise<{ tags: LibraryTag[] }> {
    const rows = await this.prisma.taskSpriteLibraryTag.findMany({
      where: { accountId },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }]
    })
    return { tags: rows.map(mapTag) }
  }

  async createTag(accountId: string, input: unknown): Promise<LibraryTag> {
    const name = validateTagName(input)
    await this.ensureAccount(accountId)

    try {
      const created = await this.prisma.taskSpriteLibraryTag.create({
        data: { accountId, name }
      })
      return mapTag(created)
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(`Tag "${name}" already exists`)
      }
      throw error
    }
  }

  async renameTag(accountId: string, tagId: string, input: unknown): Promise<LibraryTag> {
    const id = assertUuid(tagId, 'tagId')
    const name = validateTagName(input)

    const existing = await this.prisma.taskSpriteLibraryTag.findFirst({
      where: { id, accountId }
    })
    if (!existing) {
      throw new NotFoundException('Tag not found')
    }
    if (existing.name === name) {
      return mapTag(existing)
    }

    try {
      const updated = await this.prisma.taskSpriteLibraryTag.update({
        where: { id },
        data: { name }
      })
      return mapTag(updated)
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(`Tag "${name}" already exists`)
      }
      throw error
    }
  }

  async deleteTag(accountId: string, tagId: string): Promise<{ deleted: true; id: string }> {
    const id = assertUuid(tagId, 'tagId')

    const existing = await this.prisma.taskSpriteLibraryTag.findFirst({
      where: { id, accountId },
      select: { id: true }
    })
    if (!existing) {
      throw new NotFoundException('Tag not found')
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.taskSpriteLibraryArtifactTag.deleteMany({
        where: { tagId: id }
      })
      await tx.taskSpriteLibraryTag.deleteMany({
        where: { id, accountId }
      })
    })

    return { deleted: true, id }
  }

  async listArtifacts(
    accountId: string,
    query?: { projectTag?: string; tagId?: string; taskId?: string; q?: string }
  ): Promise<LibraryArtifactsListResponse> {
    const projectTag = query?.projectTag?.trim()
    const rawTagId = query?.tagId?.trim()
    const tagId = rawTagId ? assertUuid(rawTagId, 'tagId') : undefined
    const taskId = query?.taskId?.trim()
    const q = query?.q?.trim()

    const where: Prisma.TaskSpriteLibraryArtifactWhereInput = {
      accountId,
      deletedAt: null
    }

    if (projectTag) {
      where.projectTag = projectTag
    }

    if (tagId) {
      where.tags = {
        some: {
          tagId
        }
      }
    }

    if (taskId) {
      where.taskId = taskId
    }

    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } }
      ]
    }

    const rows = await this.prisma.taskSpriteLibraryArtifact.findMany({
      where,
      include: {
        tags: {
          include: {
            tag: true
          },
          orderBy: {
            tag: {
              name: 'asc'
            }
          }
        }
      },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }]
    })

    const versionIds = rows
      .map((row) => row.currentVersionId)
      .filter((id): id is string => Boolean(id))

    const versions = versionIds.length
      ? await this.prisma.taskSpriteLibraryVersion.findMany({
          where: {
            accountId,
            id: { in: versionIds }
          }
        })
      : []

    const versionById = new Map<string, TaskSpriteLibraryVersion>(
      versions.map((version) => [version.id, version])
    )

    const artifacts: LibraryArtifactSummary[] = rows.map((row) => {
      const currentVersion = row.currentVersionId
        ? versionById.get(row.currentVersionId) ?? null
        : null
      return mapArtifactSummary(row, currentVersion)
    })

    return { artifacts }
  }

  async getArtifact(accountId: string, artifactId: string): Promise<LibraryArtifactDetail> {
    const id = assertUuid(artifactId, 'artifactId')

    const row = await this.prisma.taskSpriteLibraryArtifact.findFirst({
      where: {
        id,
        accountId,
        deletedAt: null
      },
      include: {
        tags: {
          include: {
            tag: true
          },
          orderBy: {
            tag: {
              name: 'asc'
            }
          }
        },
        versions: {
          where: {
            accountId,
            uploadStatus: 'ready'
          },
          orderBy: {
            versionNumber: 'desc'
          }
        }
      }
    })

    if (!row) {
      throw new NotFoundException('Artifact not found')
    }

    const currentVersion = row.currentVersionId
      ? row.versions.find((version) => version.id === row.currentVersionId) ?? null
      : null

    return {
      ...mapArtifactSummary(row, currentVersion),
      versions: row.versions.map(mapVersionSummary)
    }
  }

  async updateArtifact(
    accountId: string,
    artifactId: string,
    input: unknown
  ): Promise<LibraryArtifactDetail> {
    const id = assertUuid(artifactId, 'artifactId')
    const parsed = validateUpdateArtifactRequest(input)

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.taskSpriteLibraryArtifact.findFirst({
        where: {
          id,
          accountId,
          deletedAt: null
        },
        select: { id: true }
      })

      if (!existing) {
        throw new NotFoundException('Artifact not found')
      }

      if (parsed.tagIds !== undefined) {
        if (parsed.tagIds.length > 0) {
          const ownedTags = await tx.taskSpriteLibraryTag.findMany({
            where: {
              accountId,
              id: { in: parsed.tagIds }
            },
            select: { id: true }
          })
          if (ownedTags.length !== parsed.tagIds.length) {
            throw new BadRequestException('One or more tagIds do not exist in this workspace')
          }
        }

        await tx.taskSpriteLibraryArtifactTag.deleteMany({
          where: { artifactId: id }
        })

        if (parsed.tagIds.length > 0) {
          await tx.taskSpriteLibraryArtifactTag.createMany({
            data: parsed.tagIds.map((tagId) => ({
              artifactId: id,
              tagId
            })),
            skipDuplicates: true
          })
        }
      }

      const data: Prisma.TaskSpriteLibraryArtifactUpdateInput = {}
      if (parsed.title !== undefined) data.title = parsed.title
      if (parsed.description !== undefined) data.description = parsed.description
      if (parsed.projectTag !== undefined) data.projectTag = parsed.projectTag
      if (parsed.taskId !== undefined) data.taskId = parsed.taskId

      if (Object.keys(data).length > 0 || parsed.tagIds !== undefined) {
        data.updatedAt = new Date()
        await tx.taskSpriteLibraryArtifact.update({
          where: { id },
          data
        })
      }
    })

    return this.getArtifact(accountId, id)
  }

  async deleteArtifact(
    accountId: string,
    artifactId: string
  ): Promise<{ deleted: true; id: string; deletedAt: string }> {
    const id = assertUuid(artifactId, 'artifactId')

    const existing = await this.prisma.taskSpriteLibraryArtifact.findFirst({
      where: {
        id,
        accountId,
        deletedAt: null
      },
      select: { id: true }
    })

    if (!existing) {
      throw new NotFoundException('Artifact not found')
    }

    const deletedAt = new Date()
    await this.prisma.taskSpriteLibraryArtifact.updateMany({
      where: {
        id,
        accountId,
        deletedAt: null
      },
      data: {
        deletedAt
      }
    })

    return {
      deleted: true,
      id,
      deletedAt: deletedAt.toISOString()
    }
  }

  async initUpload(accountId: string, input: unknown): Promise<InitLibraryUploadResponse> {
    const parsed = validateInitUploadRequest(input)
    await this.ensureAccount(accountId)

    const declaredAssetsBytes = parsed.assets
      ? parsed.assets.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0)
      : 0
    const incomingBytes = Math.max(parsed.sizeBytes ?? 0, declaredAssetsBytes)

    const uploadMode: LibraryUploadMode = parsed.uploadMode ?? 'single'
    const { kind, mimeType } = classifyArtifactKind(
      parsed.fileName,
      parsed.mimeType,
      parsed.kind,
      uploadMode
    )
    const uploadExpiresAt = new Date(Date.now() + DEFAULT_UPLOAD_TTL_MS)

    const { createdVersion, storageProvider, driver, quota } = await this.prisma
      .$transaction(async (tx) => {
        await lockLibraryStorageAccount(tx, accountId)
        const { mode: storageProvider, driver } = await this.storageConfig.resolveStorageForAccount(accountId, tx)
        const quota = await this.storageConfig.assertQuotaForUpload(accountId, storageProvider, incomingBytes, undefined, tx)
        if (parsed.artifactId) {
          const artifact = await tx.taskSpriteLibraryArtifact.findFirst({
            where: {
              id: parsed.artifactId,
              accountId,
              deletedAt: null
            },
            select: {
              id: true,
              currentVersionNumber: true
            }
          })
          if (!artifact) {
            throw new NotFoundException('Artifact not found')
          }

          const latestVersion = await tx.taskSpriteLibraryVersion.findFirst({
            where: { artifactId: artifact.id },
            orderBy: { versionNumber: 'desc' },
            select: { versionNumber: true }
          })
          const versionNumber = Math.max(latestVersion?.versionNumber ?? 0, artifact.currentVersionNumber) + 1
          const storageKey = buildVersionStorageKey(accountId, artifact.id, versionNumber, parsed.fileName)
          const htmlBundlePrefix =
            kind === 'html' ? buildHtmlBundlePrefix(accountId, artifact.id, versionNumber) : null
          const htmlEntryPath =
            kind === 'html'
              ? (parsed.htmlEntryPath ?? (uploadMode === 'html_zip' ? null : deriveSingleHtmlEntryName(parsed.fileName)))
              : null

          const createdVersion = await tx.taskSpriteLibraryVersion.create({
            data: {
              artifactId: artifact.id,
              accountId,
              versionNumber,
              fileName: parsed.fileName,
              mimeType,
              kind,
              sizeBytes: incomingBytes,
              sha256: '',
              storageKey,
              storageProvider,
              uploadStatus: 'uploading',
              uploadExpiresAt,
              previewStatus: 'none',
              htmlEntryPath,
              htmlBundlePrefix,
              note: parsed.note ?? null
            }
          })
          return { createdVersion, storageProvider, driver, quota }
        }

        if (parsed.tagIds && parsed.tagIds.length > 0) {
          const ownedTags = await tx.taskSpriteLibraryTag.findMany({
            where: {
              accountId,
              id: { in: parsed.tagIds }
            },
            select: { id: true }
          })
          if (ownedTags.length !== parsed.tagIds.length) {
            throw new BadRequestException('One or more tagIds do not exist in this workspace')
          }
        }

        const artifact = await tx.taskSpriteLibraryArtifact.create({
          data: {
            accountId,
            title: parsed.title ?? deriveDefaultTitle(parsed.fileName),
            description: parsed.description ?? null,
            projectTag: parsed.projectTag ?? null,
            taskId: parsed.taskId ?? null,
            currentVersionId: null,
            currentVersionNumber: 0
          }
        })

        if (parsed.tagIds && parsed.tagIds.length > 0) {
          await tx.taskSpriteLibraryArtifactTag.createMany({
            data: parsed.tagIds.map((tagId) => ({
              artifactId: artifact.id,
              tagId
            })),
            skipDuplicates: true
          })
        }

        const versionNumber = 1
        const storageKey = buildVersionStorageKey(accountId, artifact.id, versionNumber, parsed.fileName)
        const htmlBundlePrefix =
          kind === 'html' ? buildHtmlBundlePrefix(accountId, artifact.id, versionNumber) : null
        const htmlEntryPath =
          kind === 'html'
            ? (parsed.htmlEntryPath ?? (uploadMode === 'html_zip' ? null : deriveSingleHtmlEntryName(parsed.fileName)))
            : null

        const createdVersion = await tx.taskSpriteLibraryVersion.create({
          data: {
            artifactId: artifact.id,
            accountId,
            versionNumber,
            fileName: parsed.fileName,
            mimeType,
            kind,
            sizeBytes: incomingBytes,
            sha256: '',
            storageKey,
            storageProvider,
            uploadStatus: 'uploading',
            uploadExpiresAt,
            previewStatus: 'none',
            htmlEntryPath,
            htmlBundlePrefix,
            note: parsed.note ?? null
          }
        })
        return { createdVersion, storageProvider, driver, quota }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
      .catch((error: unknown) => {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException('Concurrent upload initialization detected, please retry')
        }
        throw error
      })

    let contentUpload: LibraryDirectUploadTarget
    if (driver.mode === 'oss' && typeof driver.signDirectUpload === 'function') {
      const maxBytes =
        storageProvider === 'default'
          ? Math.min(
              parsed.sizeBytes ?? DEFAULT_LIBRARY_MAX_FILE_BYTES,
              DEFAULT_LIBRARY_MAX_FILE_BYTES,
              Math.max(1, quota.remainingBytes)
            )
          : (parsed.sizeBytes ?? MAX_SINGLE_FILE_BYTES)
      const signed = await driver.signDirectUpload({
        key: createdVersion.storageKey,
        contentType: createdVersion.mimeType,
        maxBytes,
        expiresAt: uploadExpiresAt
      })
      contentUpload = signed
        ? {
            method: 'POST',
            url: signed.url,
            fields: signed.fields
          }
        : {
            method: 'PUT',
            url: `/task-sprite/library/uploads/${createdVersion.id}/content`,
            headers: {
              'Content-Type': createdVersion.mimeType
            }
          }
    } else {
      contentUpload = {
        method: 'PUT',
        url: `/task-sprite/library/uploads/${createdVersion.id}/content`,
        headers: {
          'Content-Type': createdVersion.mimeType
        }
      }
    }

    return {
      artifactId: createdVersion.artifactId,
      versionId: createdVersion.id,
      versionNumber: createdVersion.versionNumber,
      kind: createdVersion.kind as LibraryArtifactKind,
      uploadMode,
      storageMode: driver.mode,
      uploadExpiresAt: uploadExpiresAt.toISOString(),
      contentUpload,
      assetUploadBaseUrl:
        uploadMode === 'html_files' ? `/task-sprite/library/uploads/${createdVersion.id}/assets` : null
    }
  }

  async uploadVersionContent(
    accountId: string,
    versionId: string,
    buffer: Buffer
  ): Promise<{ versionId: string; sizeBytes: number; sha256: string }> {
    const id = assertUuid(versionId, 'versionId')
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new BadRequestException('Upload body must not be empty')
    }
    if (buffer.length > MAX_SINGLE_FILE_BYTES) {
      throw new PayloadTooLargeException(`Upload body exceeds maximum size (${MAX_SINGLE_FILE_BYTES} bytes)`)
    }

    const version = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: { id, accountId },
      include: {
        artifact: {
          select: { deletedAt: true }
        }
      }
    })
    if (!version || version.artifact.deletedAt) {
      throw new NotFoundException('Upload version not found')
    }
    if (version.uploadStatus !== 'uploading') {
      throw new ConflictException(`Upload version is already ${version.uploadStatus}`)
    }
    if (version.uploadExpiresAt && version.uploadExpiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Upload session has expired')
    }

    const versionProvider = this.normalizeStorageProvider(version.storageProvider)
    await this.storageConfig.assertQuotaForUpload(accountId, versionProvider, buffer.length, version.id)

    const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
    await driver.putObject(version.storageKey, buffer, version.mimeType)
    await this.prisma.taskSpriteLibraryVersion.updateMany({
      where: { id: version.id, accountId, uploadStatus: 'uploading' },
      data: { sizeBytes: buffer.length }
    })
    const sha256 = createHash('sha256').update(buffer).digest('hex')

    return {
      versionId: version.id,
      sizeBytes: buffer.length,
      sha256
    }
  }

  async uploadVersionAsset(
    accountId: string,
    versionId: string,
    relativePath: string,
    buffer: Buffer
  ): Promise<{ versionId: string; path: string; sizeBytes: number }> {
    const id = assertUuid(versionId, 'versionId')
    const safePath = normalizeBundleRelativePath(relativePath)
    if (!Buffer.isBuffer(buffer)) {
      throw new BadRequestException('Asset upload body must be a binary buffer')
    }
    if (buffer.length > MAX_BUNDLE_TOTAL_BYTES) {
      throw new BadRequestException(`Asset exceeds maximum bundle size (${MAX_BUNDLE_TOTAL_BYTES} bytes)`)
    }

    const version = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: { id, accountId },
      include: {
        artifact: {
          select: { deletedAt: true }
        }
      }
    })
    if (!version || version.artifact.deletedAt) {
      throw new NotFoundException('Upload version not found')
    }
    if (version.uploadStatus !== 'uploading') {
      throw new ConflictException(`Upload version is already ${version.uploadStatus}`)
    }
    if (version.uploadExpiresAt && version.uploadExpiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Upload session has expired')
    }
    if (version.kind !== 'html' || !version.htmlBundlePrefix) {
      throw new BadRequestException('Bundle assets can only be uploaded for HTML versions')
    }

    const versionProvider = this.normalizeStorageProvider(version.storageProvider)
    const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)

    const targetKey = `${version.htmlBundlePrefix}/${safePath}`
    const existingKeys = await driver.listPrefix(version.htmlBundlePrefix)
    if (!existingKeys.includes(targetKey) && existingKeys.length >= MAX_BUNDLE_FILE_COUNT) {
      throw new BadRequestException(`HTML bundle exceeds maximum file count (${MAX_BUNDLE_FILE_COUNT})`)
    }

    let existingOtherBytes = 0
    for (const key of existingKeys) {
      if (key === targetKey) continue
      const head = await driver.headObject(key)
      if (head) {
        existingOtherBytes += head.sizeBytes
      }
    }
    const projectedBundleBytes = existingOtherBytes + buffer.length
    if (projectedBundleBytes > MAX_BUNDLE_TOTAL_BYTES) {
      throw new BadRequestException(`HTML bundle exceeds maximum total size (${MAX_BUNDLE_TOTAL_BYTES} bytes)`)
    }
    await this.storageConfig.assertQuotaForUpload(accountId, versionProvider, projectedBundleBytes, version.id)

    await driver.putObject(targetKey, buffer, guessMimeType(safePath))
    await this.prisma.taskSpriteLibraryVersion.updateMany({
      where: { id: version.id, accountId, uploadStatus: 'uploading' },
      data: { sizeBytes: Math.max(version.sizeBytes, projectedBundleBytes) }
    })
    return {
      versionId: version.id,
      path: safePath,
      sizeBytes: buffer.length
    }
  }

  async completeUpload(
    accountId: string,
    versionId: string,
    input?: unknown
  ): Promise<CompleteLibraryUploadResponse> {
    const id = assertUuid(versionId, 'versionId')
    const parsed = validateCompleteUploadRequest(input)

    const version = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: { id, accountId },
      include: {
        artifact: {
          select: { id: true, deletedAt: true }
        }
      }
    })
    if (!version || version.artifact.deletedAt) {
      throw new NotFoundException('Upload version not found')
    }
    if (version.uploadStatus !== 'uploading') {
      throw new ConflictException(`Upload version is already ${version.uploadStatus}`)
    }
    if (version.uploadExpiresAt && version.uploadExpiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Upload session has expired')
    }

    const versionProvider = this.normalizeStorageProvider(version.storageProvider)
    const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)

    let originalObj = await driver.getObject(version.storageKey)
    const isHtmlZip =
      version.kind === 'html' &&
      (extractExtension(version.fileName) === '.zip' || version.mimeType.toLowerCase().includes('zip'))

    let resolvedHtmlBundlePrefix: string | null = version.htmlBundlePrefix
    let resolvedHtmlEntryPath: string | null = parsed.htmlEntryPath ?? version.htmlEntryPath ?? null
    let actualSha256: string
    let actualSizeBytes: number

    if (isHtmlZip) {
      if (!originalObj || originalObj.sizeBytes < 1) {
        throw new BadRequestException('Uploaded ZIP archive not found in storage')
      }
      if (originalObj.sizeBytes > MAX_SINGLE_FILE_BYTES) {
        await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
        throw new PayloadTooLargeException(`Uploaded file exceeds maximum size (${MAX_SINGLE_FILE_BYTES} bytes)`)
      }
      actualSizeBytes = originalObj.sizeBytes
      actualSha256 = createHash('sha256').update(originalObj.buffer).digest('hex')
      if (parsed.sha256 && parsed.sha256 !== actualSha256) {
        throw new BadRequestException('Uploaded file sha256 mismatch')
      }

      const entries = readZipBuffer(originalObj.buffer, {
        maxEntries: MAX_BUNDLE_FILE_COUNT,
        maxTotalBytes: MAX_BUNDLE_TOTAL_BYTES,
        strictBundlePaths: true
      })
      if (entries.length === 0) {
        throw new BadRequestException('HTML ZIP archive contains no files')
      }

      const extractedBytes = entries.reduce((sum, entry) => sum + entry.data.length, 0)
      const effectiveSizeBytes = Math.max(actualSizeBytes, extractedBytes)
      try {
        await this.storageConfig.assertQuotaForUpload(accountId, versionProvider, effectiveSizeBytes, version.id)
      } catch (error) {
        if (error instanceof PayloadTooLargeException) {
          await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
        }
        throw error
      }

      const requestedEntry = resolvedHtmlEntryPath
      const detectedEntry = selectHtmlEntryPath(
        entries.map((entry) => entry.name),
        requestedEntry
      )
      if (!detectedEntry) {
        throw new BadRequestException(
          requestedEntry
            ? `HTML entry file "${requestedEntry}" not found in ZIP archive`
            : 'HTML ZIP archive must contain an .html or .htm entry file'
        )
      }
      resolvedHtmlEntryPath = detectedEntry
      resolvedHtmlBundlePrefix =
        version.htmlBundlePrefix ?? buildHtmlBundlePrefix(accountId, version.artifactId, version.versionNumber)

      await driver.deletePrefix(resolvedHtmlBundlePrefix)
      for (const entry of entries) {
        await driver.putObject(
          `${resolvedHtmlBundlePrefix}/${entry.name}`,
          entry.data,
          guessMimeType(entry.name)
        )
      }
    } else if (version.kind === 'html') {
      resolvedHtmlBundlePrefix =
        version.htmlBundlePrefix ?? buildHtmlBundlePrefix(accountId, version.artifactId, version.versionNumber)
      const prefixSlash = `${resolvedHtmlBundlePrefix}/`
      const existingKeys = await driver.listPrefix(resolvedHtmlBundlePrefix)
      const relativePaths = existingKeys
        .filter((key) => key.startsWith(prefixSlash))
        .map((key) => key.slice(prefixSlash.length))
      const relativeSet = new Set(relativePaths)

      if (!originalObj) {
        const detectedEntry = selectHtmlEntryPath(relativePaths, resolvedHtmlEntryPath)
        if (!detectedEntry) {
          throw new BadRequestException('Uploaded file content is missing in storage')
        }
        const entryObj = await driver.getObject(`${resolvedHtmlBundlePrefix}/${detectedEntry}`)
        if (!entryObj || entryObj.sizeBytes < 1) {
          throw new BadRequestException('Uploaded HTML entry file is missing or empty')
        }
        await driver.putObject(version.storageKey, entryObj.buffer, version.mimeType)
        originalObj = entryObj
        resolvedHtmlEntryPath = detectedEntry
      } else {
        if (!resolvedHtmlEntryPath) {
          resolvedHtmlEntryPath =
            selectHtmlEntryPath(relativePaths, null) ?? deriveSingleHtmlEntryName(version.fileName)
        }
        if (!relativeSet.has(resolvedHtmlEntryPath)) {
          if (relativePaths.length >= MAX_BUNDLE_FILE_COUNT) {
            throw new BadRequestException(`HTML bundle exceeds maximum file count (${MAX_BUNDLE_FILE_COUNT})`)
          }
          await driver.putObject(
            `${resolvedHtmlBundlePrefix}/${resolvedHtmlEntryPath}`,
            originalObj.buffer,
            'text/html; charset=utf-8'
          )
          relativePaths.push(resolvedHtmlEntryPath)
          relativeSet.add(resolvedHtmlEntryPath)
        }
      }

      if (originalObj.sizeBytes < 1) {
        throw new BadRequestException('Uploaded file must not be empty')
      }
      if (originalObj.sizeBytes > MAX_SINGLE_FILE_BYTES) {
        await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
        throw new PayloadTooLargeException(`Uploaded file exceeds maximum size (${MAX_SINGLE_FILE_BYTES} bytes)`)
      }
      actualSizeBytes = originalObj.sizeBytes
      actualSha256 = createHash('sha256').update(originalObj.buffer).digest('hex')
      if (parsed.sha256 && parsed.sha256 !== actualSha256) {
        throw new BadRequestException('Uploaded file sha256 mismatch')
      }

      if (relativePaths.length > MAX_BUNDLE_FILE_COUNT) {
        throw new BadRequestException(`HTML bundle exceeds maximum file count (${MAX_BUNDLE_FILE_COUNT})`)
      }
      let totalBundleBytes = 0
      for (const rel of relativePaths) {
        const head = await driver.headObject(`${resolvedHtmlBundlePrefix}/${rel}`)
        if (head) {
          totalBundleBytes += head.sizeBytes
          if (totalBundleBytes > MAX_BUNDLE_TOTAL_BYTES) {
            await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
            throw new BadRequestException(
              `HTML bundle exceeds maximum total size (${MAX_BUNDLE_TOTAL_BYTES} bytes)`
            )
          }
        }
      }

      const effectiveSizeBytes = Math.max(actualSizeBytes, totalBundleBytes)
      try {
        await this.storageConfig.assertQuotaForUpload(accountId, versionProvider, effectiveSizeBytes, version.id)
      } catch (error) {
        if (error instanceof PayloadTooLargeException) {
          await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
        }
        throw error
      }
      actualSizeBytes = effectiveSizeBytes
    } else {
      if (!originalObj || originalObj.sizeBytes < 1) {
        throw new BadRequestException('Uploaded file content is missing in storage')
      }
      if (originalObj.sizeBytes > MAX_SINGLE_FILE_BYTES) {
        await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
        throw new PayloadTooLargeException(`Uploaded file exceeds maximum size (${MAX_SINGLE_FILE_BYTES} bytes)`)
      }
      actualSizeBytes = originalObj.sizeBytes
      actualSha256 = createHash('sha256').update(originalObj.buffer).digest('hex')
      if (parsed.sha256 && parsed.sha256 !== actualSha256) {
        throw new BadRequestException('Uploaded file sha256 mismatch')
      }

      try {
        await this.storageConfig.assertQuotaForUpload(accountId, versionProvider, actualSizeBytes, version.id)
      } catch (error) {
        if (error instanceof PayloadTooLargeException) {
          await this.cleanupAbortedUpload(driver, accountId, version, resolvedHtmlBundlePrefix)
        }
        throw error
      }
    }

    const now = new Date()
    await this.prisma.$transaction(async (tx) => {
      const versionUpdated = await tx.taskSpriteLibraryVersion.updateMany({
        where: {
          id: version.id,
          accountId,
          uploadStatus: 'uploading'
        },
        data: {
          uploadStatus: 'ready',
          uploadExpiresAt: null,
          sizeBytes: actualSizeBytes,
          sha256: actualSha256,
          htmlBundlePrefix: resolvedHtmlBundlePrefix,
          htmlEntryPath: resolvedHtmlEntryPath
        }
      })
      if (versionUpdated.count !== 1) {
        throw new ConflictException('Upload version is no longer in uploading state')
      }

      const artifactUpdated = await tx.taskSpriteLibraryArtifact.updateMany({
        where: {
          id: version.artifactId,
          accountId,
          deletedAt: null
        },
        data: {
          currentVersionId: version.id,
          currentVersionNumber: version.versionNumber,
          updatedAt: now
        }
      })
      if (artifactUpdated.count !== 1) {
        throw new NotFoundException('Artifact not found')
      }
    })

    try {
      await this.preview.preparePreviewForVersion(version.id)
    } catch (error) {
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: version.id },
        data: {
          previewStatus: 'failed',
          previewError: sanitizePreviewError(error)
        }
      })
    }

    const [finalArtifact, finalVersion] = await Promise.all([
      this.prisma.taskSpriteLibraryArtifact.findFirst({
        where: {
          id: version.artifactId,
          accountId,
          deletedAt: null
        },
        include: {
          tags: {
            include: { tag: true },
            orderBy: { tag: { name: 'asc' } }
          }
        }
      }),
      this.prisma.taskSpriteLibraryVersion.findFirst({
        where: {
          id: version.id,
          accountId
        }
      })
    ])

    if (!finalArtifact || !finalVersion) {
      throw new NotFoundException('Artifact or version not found after completion')
    }

    return {
      artifact: mapArtifactSummary(finalArtifact, finalVersion),
      version: mapVersionSummary(finalVersion)
    }
  }

  async abortUpload(
    accountId: string,
    versionId: string
  ): Promise<{ aborted: true; versionId: string; artifactId: string }> {
    const id = assertUuid(versionId, 'versionId')

    const version = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: { id, accountId }
    })
    if (!version) {
      throw new NotFoundException('Upload version not found')
    }
    if (version.uploadStatus === 'ready') {
      throw new ConflictException('Cannot abort a completed version')
    }

    const driver = await this.storageConfig
      .resolveStorageForVersion(accountId, version.storageProvider)
      .catch(() => null)
    if (driver) {
      await driver.deleteObject(version.storageKey)
      if (version.htmlBundlePrefix) {
        await driver.deletePrefix(version.htmlBundlePrefix)
      }
      if (version.previewStorageKey) {
        await driver.deleteObject(version.previewStorageKey)
      }
    }

    if (version.uploadStatus !== 'aborted') {
      await this.prisma.taskSpriteLibraryVersion.updateMany({
        where: {
          id: version.id,
          accountId,
          uploadStatus: 'uploading'
        },
        data: {
          uploadStatus: 'aborted',
          uploadExpiresAt: null
        }
      })
    }

    return {
      aborted: true,
      versionId: version.id,
      artifactId: version.artifactId
    }
  }

  async cleanupStaleUploads(
    now: Date = new Date()
  ): Promise<{ cleanedVersions: number; deletedObjects: number }> {
    const staleVersions = await this.prisma.taskSpriteLibraryVersion.findMany({
      where: {
        OR: [
          {
            uploadStatus: 'uploading',
            uploadExpiresAt: { lte: now }
          },
          {
            uploadStatus: 'aborted'
          }
        ]
      }
    })

    let cleanedVersions = 0
    let deletedObjects = 0

    for (const version of staleVersions) {
      let deletedForVersion = 0
      const driver = await this.storageConfig
        .resolveStorageForVersion(version.accountId, version.storageProvider)
        .catch(() => null)

      if (driver) {
        if (await driver.headObject(version.storageKey)) {
          await driver.deleteObject(version.storageKey)
          deletedForVersion += 1
        }
        if (version.htmlBundlePrefix) {
          deletedForVersion += await driver.deletePrefix(version.htmlBundlePrefix)
        }
        if (version.previewStorageKey && (await driver.headObject(version.previewStorageKey))) {
          await driver.deleteObject(version.previewStorageKey)
          deletedForVersion += 1
        }
      }

      let transitioned = false
      if (version.uploadStatus === 'uploading') {
        const res = await this.prisma.taskSpriteLibraryVersion.updateMany({
          where: {
            id: version.id,
            uploadStatus: 'uploading'
          },
          data: {
            uploadStatus: 'aborted',
            uploadExpiresAt: null
          }
        })
        transitioned = res.count > 0
      }

      deletedObjects += deletedForVersion
      if (transitioned || deletedForVersion > 0) {
        cleanedVersions += 1
      }
    }

    return {
      cleanedVersions,
      deletedObjects
    }
  }

  private async findReadyVersion(
    accountId: string,
    artifactId: string,
    versionId: string
  ): Promise<TaskSpriteLibraryVersion> {
    const artId = assertUuid(artifactId, 'artifactId')
    const verId = assertUuid(versionId, 'versionId')

    const version = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: {
        id: verId,
        artifactId: artId,
        accountId,
        uploadStatus: 'ready',
        artifact: {
          accountId,
          deletedAt: null
        }
      }
    })
    if (!version) {
      throw new NotFoundException('Artifact version not found')
    }
    return version
  }

  async downloadOriginal(
    accountId: string,
    artifactId: string,
    versionId: string
  ): Promise<LibraryBinaryResult> {
    const version = await this.findReadyVersion(accountId, artifactId, versionId)
    const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
    const stored = await driver.getObject(version.storageKey)
    if (!stored) {
      throw new NotFoundException('Original file not found in storage')
    }
    const mimeType = version.mimeType || stored.contentType || 'application/octet-stream'
    const isSvg = mimeType.toLowerCase().includes('svg') || extractExtension(version.fileName) === '.svg'
    return {
      buffer: stored.buffer,
      fileName: version.fileName,
      mimeType,
      sizeBytes: stored.sizeBytes,
      isSvg
    }
  }

  async getVersionPreview(
    accountId: string,
    artifactId: string,
    versionId: string,
    options?: { meta?: boolean; mode?: string }
  ): Promise<LibraryPreviewResult> {
    const version = await this.findReadyVersion(accountId, artifactId, versionId)
    const kind = version.kind as LibraryArtifactKind
    const previewStatus = version.previewStatus as LibraryPreviewStatus
    const basePayload: LibraryPreviewJsonResponse = {
      kind,
      versionId: version.id,
      previewStatus,
      mimeType: version.previewMimeType ?? version.mimeType ?? null,
      previewError: version.previewError ?? null,
      previewMeta: toPreviewMeta(version.previewMeta)
    }

    if (previewStatus !== 'ready') {
      return { type: 'json', payload: basePayload }
    }

    if (kind === 'markdown') {
      const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
      const stored = await driver.getObject(version.storageKey)
      if (!stored) {
        throw new NotFoundException('Markdown file not found in storage')
      }
      if (options?.mode === 'raw') {
        return {
          type: 'binary',
          buffer: stored.buffer,
          fileName: version.fileName,
          mimeType: 'text/markdown; charset=utf-8',
          sizeBytes: stored.sizeBytes,
          isSvg: false
        }
      }
      return {
        type: 'json',
        payload: {
          ...basePayload,
          mimeType: 'text/markdown; charset=utf-8',
          content: stored.buffer.toString('utf8')
        }
      }
    }

    if (kind === 'xlsx') {
      if (!version.previewStorageKey) {
        return {
          type: 'json',
          payload: {
            ...basePayload,
            previewStatus: 'failed',
            previewError: 'Spreadsheet preview object is missing'
          }
        }
      }
      const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
      const stored = await driver.getObject(version.previewStorageKey)
      if (!stored) {
        throw new NotFoundException('Spreadsheet preview not found in storage')
      }
      if (options?.mode === 'raw') {
        return {
          type: 'binary',
          buffer: stored.buffer,
          fileName: 'workbook.json',
          mimeType: 'application/json; charset=utf-8',
          sizeBytes: stored.sizeBytes,
          isSvg: false
        }
      }
      const workbook = JSON.parse(stored.buffer.toString('utf8')) as LibraryExcelPreview
      return {
        type: 'json',
        payload: {
          ...basePayload,
          mimeType: 'application/json; charset=utf-8',
          workbook
        }
      }
    }

    if (kind === 'html') {
      if (!version.htmlBundlePrefix || !version.htmlEntryPath) {
        return {
          type: 'json',
          payload: {
            ...basePayload,
            previewStatus: 'failed',
            previewError: 'HTML bundle entry file is missing'
          }
        }
      }
      const { previewUrl, expiresAt } = this.preview.issueWorkspaceSandboxUrl({
        versionId: version.id,
        accountId,
        entryPath: version.htmlEntryPath
      })
      return {
        type: 'json',
        payload: {
          ...basePayload,
          mimeType: 'text/html; charset=utf-8',
          previewUrl,
          sandboxUrl: previewUrl,
          entryPath: version.htmlEntryPath,
          expiresAt
        }
      }
    }

    if (kind === 'pdf' || kind === 'image' || kind === 'docx' || kind === 'pptx') {
      const contentUrl = `/task-sprite/library/artifacts/${version.artifactId}/versions/${version.id}/preview?mode=raw`
      if (options?.meta) {
        return {
          type: 'json',
          payload: {
            ...basePayload,
            contentUrl
          }
        }
      }

      const isOffice = kind === 'docx' || kind === 'pptx'
      const storageKey = isOffice ? version.previewStorageKey : version.storageKey
      if (!storageKey) {
        throw new NotFoundException('Preview object not found in storage')
      }
      const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
      const stored = await driver.getObject(storageKey)
      if (!stored) {
        throw new NotFoundException('Preview object not found in storage')
      }
      const mimeType =
        version.previewMimeType ||
        (isOffice ? 'application/pdf' : version.mimeType) ||
        stored.contentType ||
        'application/octet-stream'
      const fileName = isOffice ? `${version.fileName}.pdf` : version.fileName
      const isSvg = mimeType.toLowerCase().includes('svg') || extractExtension(fileName) === '.svg'
      return {
        type: 'binary',
        buffer: stored.buffer,
        fileName,
        mimeType,
        sizeBytes: stored.sizeBytes,
        isSvg
      }
    }

    return { type: 'json', payload: basePayload }
  }

  async retryPreview(
    accountId: string,
    artifactId: string,
    versionId: string
  ): Promise<LibraryVersionSummary> {
    const version = await this.findReadyVersion(accountId, artifactId, versionId)

    try {
      await this.preview.preparePreviewForVersion(version.id)
    } catch (error) {
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: version.id },
        data: {
          previewStatus: 'failed',
          previewError: sanitizePreviewError(error)
        }
      })
    }

    const updated = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: {
        id: version.id,
        accountId
      }
    })
    if (!updated) {
      throw new NotFoundException('Artifact version not found')
    }
    return mapVersionSummary(updated)
  }

  async readSandboxHtmlAsset(
    previewToken: string,
    assetPath: string
  ): Promise<LibrarySandboxAssetResult> {
    const payload = verifyPreviewToken(previewToken)
    const safeRelativePath = normalizeBundleRelativePath(assetPath)

    const version = await this.prisma.taskSpriteLibraryVersion.findFirst({
      where: {
        id: payload.versionId,
        accountId: payload.accountId,
        uploadStatus: 'ready',
        kind: 'html',
        artifact: {
          accountId: payload.accountId,
          deletedAt: null
        }
      },
      select: {
        id: true,
        htmlBundlePrefix: true,
        storageProvider: true
      }
    })
    if (!version || !version.htmlBundlePrefix) {
      throw new NotFoundException('HTML preview bundle not found')
    }

    const cleanPrefix = version.htmlBundlePrefix.replace(/^\/+/, '').replace(/\/+$/, '')
    const storageKey = `${cleanPrefix}/${safeRelativePath}`
    if (!storageKey.startsWith(`${cleanPrefix}/`)) {
      throw new BadRequestException('Invalid bundle asset path')
    }

    const driver = await this.storageConfig.resolveStorageForVersion(payload.accountId, version.storageProvider)
    const stored = await driver.getObject(storageKey)
    if (!stored) {
      throw new NotFoundException('Bundle asset not found')
    }

    return {
      buffer: stored.buffer,
      mimeType: guessMimeType(safeRelativePath, 'application/octet-stream'),
      sizeBytes: stored.sizeBytes
    }
  }

  async restoreVersion(
    accountId: string,
    artifactId: string,
    versionId: string,
    input?: unknown
  ): Promise<RestoreLibraryVersionResponse> {
    const artId = assertUuid(artifactId, 'artifactId')
    const verId = assertUuid(versionId, 'versionId')
    const parsed = validateRestoreVersionRequest(input)

    const source = await this.findReadyVersion(accountId, artId, verId)
    const sourceProvider = this.normalizeStorageProvider(source.storageProvider)
    const sourceDriver = await this.storageConfig.resolveStorageForVersion(accountId, sourceProvider)
    const sourceHead = await sourceDriver.headObject(source.storageKey)
    if (!sourceHead) {
      throw new NotFoundException('Source version original object not found in storage')
    }

    const restoreBytes = Math.max(source.sizeBytes, sourceHead.sizeBytes)

    const { reservedVersion, targetProvider, targetDriver } = await this.prisma
      .$transaction(async (tx) => {
        await lockLibraryStorageAccount(tx, accountId)
        const { mode: targetProvider, driver: targetDriver } = await this.storageConfig.resolveStorageForAccount(accountId, tx)
        await this.storageConfig.assertQuotaForUpload(accountId, targetProvider, restoreBytes, undefined, tx)
        const artifact = await tx.taskSpriteLibraryArtifact.findFirst({
          where: {
            id: artId,
            accountId,
            deletedAt: null
          },
          select: {
            id: true,
            currentVersionNumber: true
          }
        })
        if (!artifact) {
          throw new NotFoundException('Artifact not found')
        }

        const latest = await tx.taskSpriteLibraryVersion.findFirst({
          where: { artifactId: artId },
          orderBy: { versionNumber: 'desc' },
          select: { versionNumber: true }
        })
        const nextVersionNumber = Math.max(latest?.versionNumber ?? 0, artifact.currentVersionNumber) + 1
        const newStorageKey = buildVersionStorageKey(accountId, artId, nextVersionNumber, source.fileName)
        const newHtmlBundlePrefix =
          source.kind === 'html' ? buildHtmlBundlePrefix(accountId, artId, nextVersionNumber) : null

        const reservedVersion = await tx.taskSpriteLibraryVersion.create({
          data: {
            artifactId: artId,
            accountId,
            versionNumber: nextVersionNumber,
            fileName: source.fileName,
            mimeType: source.mimeType,
            kind: source.kind,
            sizeBytes: source.sizeBytes,
            sha256: source.sha256,
            storageKey: newStorageKey,
            storageProvider: targetProvider,
            uploadStatus: 'uploading',
            uploadExpiresAt: new Date(Date.now() + DEFAULT_UPLOAD_TTL_MS),
            previewStatus: 'none',
            htmlEntryPath: source.htmlEntryPath,
            htmlBundlePrefix: newHtmlBundlePrefix,
            restoredFromVersionId: source.id,
            note: parsed.note ?? `Restored from v${source.versionNumber}`
          }
        })
        return { reservedVersion, targetProvider, targetDriver }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
      .catch((error: unknown) => {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException('Concurrent version creation detected, please retry')
        }
        throw error
      })

    let newPreviewStorageKey: string | null = null
    let reuseReadyPreview = false

    const transferObject = async (srcKey: string, dstKey: string, contentType?: string): Promise<void> => {
      if (sourceProvider === targetProvider) {
        await targetDriver.copyObject(srcKey, dstKey, contentType)
        return
      }
      const data = await sourceDriver.getObject(srcKey)
      if (!data) {
        throw new NotFoundException('Source object not found during cross-storage restore')
      }
      await targetDriver.putObject(dstKey, data.buffer, contentType ?? data.contentType ?? 'application/octet-stream')
    }

    try {
      await transferObject(source.storageKey, reservedVersion.storageKey, source.mimeType)

      if (source.kind === 'html' && source.htmlBundlePrefix && reservedVersion.htmlBundlePrefix) {
        const srcPrefix = source.htmlBundlePrefix.replace(/^\/+/, '').replace(/\/+$/, '')
        const srcPrefixSlash = `${srcPrefix}/`
        const srcKeys = await sourceDriver.listPrefix(srcPrefix)
        for (const srcKey of srcKeys) {
          if (!srcKey.startsWith(srcPrefixSlash)) continue
          const relPath = srcKey.slice(srcPrefixSlash.length)
          await transferObject(
            srcKey,
            `${reservedVersion.htmlBundlePrefix}/${relPath}`,
            guessMimeType(relPath)
          )
        }
      }

      if (source.previewStatus === 'ready') {
        if (source.previewStorageKey) {
          const previewHead = await sourceDriver.headObject(source.previewStorageKey)
          if (previewHead) {
            const previewLeaf = source.previewStorageKey.split('/preview/').pop() || 'preview'
            newPreviewStorageKey = `${accountId}/artifacts/${artId}/v${reservedVersion.versionNumber}/preview/${previewLeaf}`
            await transferObject(
              source.previewStorageKey,
              newPreviewStorageKey,
              source.previewMimeType ?? undefined
            )
            reuseReadyPreview = true
          }
        } else {
          reuseReadyPreview = true
        }
      }

      const now = new Date()
      await this.prisma.$transaction(async (tx) => {
        const versionUpdated = await tx.taskSpriteLibraryVersion.updateMany({
          where: {
            id: reservedVersion.id,
            accountId,
            uploadStatus: 'uploading'
          },
          data: {
            uploadStatus: 'ready',
            uploadExpiresAt: null,
            previewStatus: reuseReadyPreview ? 'ready' : 'none',
            previewStorageKey: reuseReadyPreview ? newPreviewStorageKey : null,
            previewMimeType: reuseReadyPreview ? source.previewMimeType : null,
            previewMeta: reuseReadyPreview
              ? ((source.previewMeta ?? Prisma.DbNull) as Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput)
              : Prisma.DbNull,
            previewError: null
          }
        })
        if (versionUpdated.count !== 1) {
          throw new ConflictException('Restored version state changed unexpectedly')
        }

        const artifactUpdated = await tx.taskSpriteLibraryArtifact.updateMany({
          where: {
            id: artId,
            accountId,
            deletedAt: null
          },
          data: {
            currentVersionId: reservedVersion.id,
            currentVersionNumber: reservedVersion.versionNumber,
            updatedAt: now
          }
        })
        if (artifactUpdated.count !== 1) {
          throw new NotFoundException('Artifact not found')
        }
      })
    } catch (error) {
      await targetDriver.deleteObject(reservedVersion.storageKey).catch(() => undefined)
      if (reservedVersion.htmlBundlePrefix) {
        await targetDriver.deletePrefix(reservedVersion.htmlBundlePrefix).catch(() => undefined)
      }
      if (newPreviewStorageKey) {
        await targetDriver.deleteObject(newPreviewStorageKey).catch(() => undefined)
      }
      await this.prisma.taskSpriteLibraryVersion
        .updateMany({
          where: { id: reservedVersion.id, accountId, uploadStatus: 'uploading' },
          data: { uploadStatus: 'aborted', uploadExpiresAt: null }
        })
        .catch(() => undefined)
      throw error
    }

    if (!reuseReadyPreview) {
      try {
        await this.preview.preparePreviewForVersion(reservedVersion.id)
      } catch (error) {
        await this.prisma.taskSpriteLibraryVersion.update({
          where: { id: reservedVersion.id },
          data: {
            previewStatus: 'failed',
            previewError: sanitizePreviewError(error)
          }
        })
      }
    }

    const [finalArtifact, finalVersion] = await Promise.all([
      this.prisma.taskSpriteLibraryArtifact.findFirst({
        where: { id: artId, accountId, deletedAt: null },
        include: {
          tags: {
            include: { tag: true },
            orderBy: { tag: { name: 'asc' } }
          }
        }
      }),
      this.prisma.taskSpriteLibraryVersion.findFirst({
        where: { id: reservedVersion.id, accountId }
      })
    ])

    if (!finalArtifact || !finalVersion) {
      throw new NotFoundException('Artifact or version not found after restore')
    }

    return {
      artifact: mapArtifactSummary(finalArtifact, finalVersion),
      version: mapVersionSummary(finalVersion)
    }
  }

  async listDeliveries(accountId: string): Promise<LibraryDeliveriesListResponse> {
    const rows = await this.prisma.taskSpriteLibraryDelivery.findMany({
      where: { accountId },
      include: {
        items: {
          include: {
            version: {
              select: {
                previewStatus: true,
                previewError: true,
                htmlEntryPath: true
              }
            }
          },
          orderBy: { sortOrder: 'asc' }
        }
      },
      orderBy: [{ createdAt: 'desc' }]
    })
    return {
      deliveries: rows.map(mapDeliverySummary)
    }
  }

  async createDelivery(accountId: string, input: unknown): Promise<LibraryDeliverySummary> {
    const parsed = validateCreateDeliveryRequest(input)
    await this.ensureAccount(accountId)

    interface ResolvedDeliveryPair {
      artifact: TaskSpriteLibraryArtifact
      version: TaskSpriteLibraryVersion
    }

    const pairs: ResolvedDeliveryPair[] = []

    if (parsed.scopeType === 'project' && parsed.items === undefined) {
      const artifacts = await this.prisma.taskSpriteLibraryArtifact.findMany({
        where: {
          accountId,
          deletedAt: null,
          projectTag: parsed.projectTag!,
          currentVersionId: { not: null }
        },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        take: 200
      })

      const currentVersionIds = artifacts
        .map((artifact) => artifact.currentVersionId)
        .filter((id): id is string => Boolean(id))

      const versions = currentVersionIds.length
        ? await this.prisma.taskSpriteLibraryVersion.findMany({
            where: {
              accountId,
              id: { in: currentVersionIds },
              uploadStatus: 'ready'
            }
          })
        : []
      const versionById = new Map(versions.map((version) => [version.id, version]))

      for (const artifact of artifacts) {
        if (!artifact.currentVersionId) continue
        const version = versionById.get(artifact.currentVersionId)
        if (!version || version.artifactId !== artifact.id) continue
        pairs.push({ artifact, version })
      }

      if (pairs.length === 0) {
        throw new BadRequestException(`No ready artifacts found for project "${parsed.projectTag}"`)
      }
    } else {
      const requestedItems = parsed.items ?? []
      if (requestedItems.length === 0) {
        throw new BadRequestException('Delivery requires at least one item')
      }

      const uniqueArtifactIds = Array.from(new Set(requestedItems.map((item) => item.artifactId)))
      const artifacts = await this.prisma.taskSpriteLibraryArtifact.findMany({
        where: {
          accountId,
          deletedAt: null,
          id: { in: uniqueArtifactIds }
        }
      })
      const artifactById = new Map(artifacts.map((artifact) => [artifact.id, artifact]))

      for (const item of requestedItems) {
        const artifact = artifactById.get(item.artifactId)
        if (!artifact) {
          throw new NotFoundException('One or more artifacts not found')
        }
        if (parsed.scopeType === 'project' && parsed.projectTag && artifact.projectTag !== parsed.projectTag) {
          throw new BadRequestException('Selected artifacts must belong to the specified projectTag')
        }
      }

      const targetVersionIds = new Set<string>()
      for (const item of requestedItems) {
        const artifact = artifactById.get(item.artifactId)!
        const resolvedVersionId = item.versionId ?? artifact.currentVersionId
        if (!resolvedVersionId) {
          throw new BadRequestException('Artifact does not have a ready version to deliver')
        }
        targetVersionIds.add(resolvedVersionId)
      }

      const versions = await this.prisma.taskSpriteLibraryVersion.findMany({
        where: {
          accountId,
          id: { in: Array.from(targetVersionIds) },
          uploadStatus: 'ready'
        }
      })
      const versionById = new Map(versions.map((version) => [version.id, version]))

      for (const item of requestedItems) {
        const artifact = artifactById.get(item.artifactId)!
        const resolvedVersionId = item.versionId ?? artifact.currentVersionId!
        const version = versionById.get(resolvedVersionId)
        if (!version || version.artifactId !== artifact.id) {
          throw new NotFoundException('One or more artifact versions not found or not ready')
        }
        pairs.push({ artifact, version })
      }
    }

    const token = randomBytes(24).toString('base64url')
    const created = await this.prisma.taskSpriteLibraryDelivery.create({
      data: {
        accountId,
        token,
        title: parsed.title,
        note: parsed.note ?? null,
        scopeType: parsed.scopeType,
        projectTag: parsed.projectTag ?? null,
        status: 'active',
        items: {
          create: pairs.map(({ artifact, version }, index) => ({
            sortOrder: index,
            artifactId: artifact.id,
            versionId: version.id,
            snapshotTitle: artifact.title,
            snapshotDescription: artifact.description ?? null,
            snapshotProjectTag: artifact.projectTag ?? null,
            snapshotFileName: version.fileName,
            snapshotKind: version.kind,
            snapshotMimeType: version.mimeType,
            snapshotSizeBytes: version.sizeBytes,
            snapshotVersionNumber: version.versionNumber
          }))
        }
      },
      include: {
        items: {
          include: {
            version: {
              select: {
                previewStatus: true,
                previewError: true,
                htmlEntryPath: true
              }
            }
          },
          orderBy: { sortOrder: 'asc' }
        }
      }
    })

    return mapDeliverySummary(created)
  }

  async revokeDelivery(accountId: string, deliveryId: string): Promise<LibraryDeliverySummary> {
    const id = assertUuid(deliveryId, 'deliveryId')
    const existing = await this.prisma.taskSpriteLibraryDelivery.findFirst({
      where: { id, accountId },
      select: { id: true, status: true }
    })
    if (!existing) {
      throw new NotFoundException('Delivery not found')
    }

    if (existing.status !== 'revoked') {
      await this.prisma.taskSpriteLibraryDelivery.updateMany({
        where: { id, accountId },
        data: {
          status: 'revoked',
          revokedAt: new Date()
        }
      })
    }

    const updated = await this.prisma.taskSpriteLibraryDelivery.findFirst({
      where: { id, accountId },
      include: {
        items: {
          include: {
            version: {
              select: {
                previewStatus: true,
                previewError: true,
                htmlEntryPath: true
              }
            }
          },
          orderBy: { sortOrder: 'asc' }
        }
      }
    })
    if (!updated) {
      throw new NotFoundException('Delivery not found')
    }
    return mapDeliverySummary(updated)
  }

  private async findActivePublicDelivery(token: string) {
    if (typeof token !== 'string' || !PUBLIC_TOKEN_REGEX.test(token)) {
      throw new NotFoundException('Delivery not found')
    }
    const delivery = await this.prisma.taskSpriteLibraryDelivery.findUnique({
      where: { token },
      include: {
        items: {
          include: {
            version: {
              select: {
                previewStatus: true,
                previewError: true,
                htmlEntryPath: true
              }
            }
          },
          orderBy: { sortOrder: 'asc' }
        }
      }
    })
    if (!delivery) {
      throw new NotFoundException('Delivery not found')
    }
    if (delivery.status === 'revoked') {
      throw new GoneException('This delivery link has been revoked')
    }
    return delivery
  }

  private async findActivePublicDeliveryItem(token: string, itemId: string) {
    if (typeof token !== 'string' || !PUBLIC_TOKEN_REGEX.test(token)) {
      throw new NotFoundException('Delivery not found')
    }
    const delivery = await this.prisma.taskSpriteLibraryDelivery.findUnique({
      where: { token },
      select: { id: true, token: true, status: true }
    })
    if (!delivery) {
      throw new NotFoundException('Delivery not found')
    }
    if (delivery.status === 'revoked') {
      throw new GoneException('This delivery link has been revoked')
    }

    const id = assertUuid(itemId, 'itemId')
    const item = await this.prisma.taskSpriteLibraryDeliveryItem.findFirst({
      where: {
        id,
        deliveryId: delivery.id
      },
      include: {
        version: true
      }
    })
    if (!item || item.version.uploadStatus !== 'ready') {
      throw new NotFoundException('Delivery item not found')
    }
    return { delivery, item }
  }

  async getPublicDelivery(token: string): Promise<PublicLibraryDeliveryResponse> {
    const delivery = await this.findActivePublicDelivery(token)
    return {
      title: delivery.title,
      note: delivery.note ?? null,
      scopeType: delivery.scopeType as LibraryDeliveryScopeType,
      projectTag: delivery.projectTag ?? null,
      createdAt: delivery.createdAt.toISOString(),
      items: delivery.items.map((item) => ({
        id: item.id,
        sortOrder: item.sortOrder,
        title: item.snapshotTitle,
        description: item.snapshotDescription ?? null,
        projectTag: item.snapshotProjectTag ?? null,
        fileName: item.snapshotFileName,
        kind: item.snapshotKind as LibraryArtifactKind,
        mimeType: item.snapshotMimeType,
        sizeBytes: item.snapshotSizeBytes,
        versionNumber: item.snapshotVersionNumber,
        previewStatus: item.version.previewStatus as LibraryPreviewStatus,
        previewError: item.version.previewError ?? null,
        htmlEntryPath: item.version.htmlEntryPath ?? null,
        originalUrl: `/task-sprite/public/deliveries/${delivery.token}/items/${item.id}/original`,
        previewUrl: `/task-sprite/public/deliveries/${delivery.token}/items/${item.id}/preview`,
        bundleEntryUrl:
          item.snapshotKind === 'html' && item.version.htmlEntryPath
            ? `/task-sprite/public/deliveries/${delivery.token}/items/${item.id}/bundle/${encodeBundlePath(item.version.htmlEntryPath)}`
            : null
      }))
    }
  }

  async downloadPublicItemOriginal(token: string, itemId: string): Promise<LibraryBinaryResult> {
    const { item } = await this.findActivePublicDeliveryItem(token, itemId)
    const driver = await this.storageConfig.resolveStorageForVersion(
      item.version.accountId,
      item.version.storageProvider
    )
    const stored = await driver.getObject(item.version.storageKey)
    if (!stored) {
      throw new NotFoundException('Original file not found in storage')
    }
    const mimeType = item.snapshotMimeType || stored.contentType || 'application/octet-stream'
    const isSvg = mimeType.toLowerCase().includes('svg') || extractExtension(item.snapshotFileName) === '.svg'
    return {
      buffer: stored.buffer,
      fileName: item.snapshotFileName,
      mimeType,
      sizeBytes: stored.sizeBytes,
      isSvg
    }
  }

  async getPublicItemPreview(
    token: string,
    itemId: string,
    options?: { meta?: boolean; mode?: string }
  ): Promise<LibraryPreviewResult> {
    const { delivery, item } = await this.findActivePublicDeliveryItem(token, itemId)
    const version = item.version
    const accountId = version.accountId
    const kind = item.snapshotKind as LibraryArtifactKind
    const previewStatus = version.previewStatus as LibraryPreviewStatus
    const basePayload: LibraryPreviewJsonResponse = {
      kind,
      versionId: version.id,
      previewStatus,
      mimeType: version.previewMimeType ?? item.snapshotMimeType ?? null,
      previewError: version.previewError ?? null,
      previewMeta: toPreviewMeta(version.previewMeta)
    }

    if (previewStatus !== 'ready') {
      return { type: 'json', payload: basePayload }
    }

    if (kind === 'markdown') {
      const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
      const stored = await driver.getObject(version.storageKey)
      if (!stored) {
        throw new NotFoundException('Markdown file not found in storage')
      }
      if (options?.mode === 'raw') {
        return {
          type: 'binary',
          buffer: stored.buffer,
          fileName: item.snapshotFileName,
          mimeType: 'text/markdown; charset=utf-8',
          sizeBytes: stored.sizeBytes,
          isSvg: false
        }
      }
      return {
        type: 'json',
        payload: {
          ...basePayload,
          mimeType: 'text/markdown; charset=utf-8',
          content: stored.buffer.toString('utf8')
        }
      }
    }

    if (kind === 'xlsx') {
      if (!version.previewStorageKey) {
        return {
          type: 'json',
          payload: {
            ...basePayload,
            previewStatus: 'failed',
            previewError: 'Spreadsheet preview object is missing'
          }
        }
      }
      const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
      const stored = await driver.getObject(version.previewStorageKey)
      if (!stored) {
        throw new NotFoundException('Spreadsheet preview not found in storage')
      }
      if (options?.mode === 'raw') {
        return {
          type: 'binary',
          buffer: stored.buffer,
          fileName: 'workbook.json',
          mimeType: 'application/json; charset=utf-8',
          sizeBytes: stored.sizeBytes,
          isSvg: false
        }
      }
      const workbook = JSON.parse(stored.buffer.toString('utf8')) as LibraryExcelPreview
      return {
        type: 'json',
        payload: {
          ...basePayload,
          mimeType: 'application/json; charset=utf-8',
          workbook
        }
      }
    }

    if (kind === 'html') {
      if (!version.htmlBundlePrefix || !version.htmlEntryPath) {
        return {
          type: 'json',
          payload: {
            ...basePayload,
            previewStatus: 'failed',
            previewError: 'HTML bundle entry file is missing'
          }
        }
      }
      const bundleUrl = `/task-sprite/public/deliveries/${delivery.token}/items/${item.id}/bundle/${encodeBundlePath(version.htmlEntryPath)}`
      return {
        type: 'json',
        payload: {
          ...basePayload,
          mimeType: 'text/html; charset=utf-8',
          previewUrl: bundleUrl,
          sandboxUrl: bundleUrl,
          entryPath: version.htmlEntryPath
        }
      }
    }

    if (kind === 'pdf' || kind === 'image' || kind === 'docx' || kind === 'pptx') {
      const contentUrl = `/task-sprite/public/deliveries/${delivery.token}/items/${item.id}/preview?mode=raw`
      if (options?.meta) {
        return {
          type: 'json',
          payload: {
            ...basePayload,
            contentUrl
          }
        }
      }

      const isOffice = kind === 'docx' || kind === 'pptx'
      const storageKey = isOffice ? version.previewStorageKey : version.storageKey
      if (!storageKey) {
        throw new NotFoundException('Preview object not found in storage')
      }
      const driver = await this.storageConfig.resolveStorageForVersion(accountId, version.storageProvider)
      const stored = await driver.getObject(storageKey)
      if (!stored) {
        throw new NotFoundException('Preview object not found in storage')
      }
      const mimeType =
        version.previewMimeType ||
        (isOffice ? 'application/pdf' : item.snapshotMimeType) ||
        stored.contentType ||
        'application/octet-stream'
      const fileName = isOffice ? `${item.snapshotFileName}.pdf` : item.snapshotFileName
      const isSvg = mimeType.toLowerCase().includes('svg') || extractExtension(fileName) === '.svg'
      return {
        type: 'binary',
        buffer: stored.buffer,
        fileName,
        mimeType,
        sizeBytes: stored.sizeBytes,
        isSvg
      }
    }

    return { type: 'json', payload: basePayload }
  }

  async readPublicItemHtmlAsset(
    token: string,
    itemId: string,
    assetPath: string
  ): Promise<LibrarySandboxAssetResult> {
    const { item } = await this.findActivePublicDeliveryItem(token, itemId)
    const safeRelativePath = normalizeBundleRelativePath(assetPath)

    if (item.snapshotKind !== 'html' || !item.version.htmlBundlePrefix) {
      throw new NotFoundException('HTML preview bundle not found')
    }

    const cleanPrefix = item.version.htmlBundlePrefix.replace(/^\/+/, '').replace(/\/+$/, '')
    const storageKey = `${cleanPrefix}/${safeRelativePath}`
    if (!storageKey.startsWith(`${cleanPrefix}/`)) {
      throw new BadRequestException('Invalid bundle asset path')
    }

    const driver = await this.storageConfig.resolveStorageForVersion(
      item.version.accountId,
      item.version.storageProvider
    )
    const stored = await driver.getObject(storageKey)
    if (!stored) {
      throw new NotFoundException('Bundle asset not found')
    }

    return {
      buffer: stored.buffer,
      mimeType: guessMimeType(safeRelativePath, 'application/octet-stream'),
      sizeBytes: stored.sizeBytes
    }
  }
}

import { randomUUID } from 'node:crypto'
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common'
import {
  DEFAULT_LIBRARY_MAX_FILE_BYTES,
  DEFAULT_LIBRARY_MAX_TOTAL_BYTES
} from '@template/contracts'
import type { PrismaClient } from '../../../../generated/prisma/client.js'
import { LibraryPreviewService } from './library-preview.service.js'
import {
  CustomOssLibraryStorageDriver,
  decryptLibrarySecret,
  encryptLibrarySecret,
  LibraryStorageConfigService,
  maskAccessKeyId,
  type ResolvedCustomOssConfig
} from './library-storage-config.service.js'
import {
  LibraryStorageService,
  type LibraryStorageDriver,
  type StoredObjectData,
  type StoredObjectHead
} from './library-storage.service.js'
import { TaskSpriteLibraryService } from './task-library.service.js'

class InMemoryStorageDriver implements LibraryStorageDriver {
  readonly objects = new Map<string, { buffer: Buffer; contentType: string }>()
  readonly putCalls: string[] = []
  readonly deleteCalls: string[] = []
  failPutError: Error | null = null

  constructor(readonly mode: 'local' | 'oss' = 'local') {}

  async putObject(key: string, data: Buffer, contentType: string): Promise<{ sizeBytes: number }> {
    this.putCalls.push(key)
    if (this.failPutError) {
      throw this.failPutError
    }
    this.objects.set(key, { buffer: Buffer.from(data), contentType })
    return { sizeBytes: data.length }
  }

  async getObject(key: string): Promise<StoredObjectData | null> {
    const entry = this.objects.get(key)
    if (!entry) return null
    return {
      buffer: Buffer.from(entry.buffer),
      contentType: entry.contentType,
      sizeBytes: entry.buffer.length
    }
  }

  async headObject(key: string): Promise<StoredObjectHead | null> {
    const entry = this.objects.get(key)
    if (!entry) return null
    return {
      sizeBytes: entry.buffer.length,
      contentType: entry.contentType
    }
  }

  async copyObject(sourceKey: string, destKey: string, contentType?: string): Promise<void> {
    const entry = this.objects.get(sourceKey)
    if (!entry) throw new Error(`Missing object: ${sourceKey}`)
    this.objects.set(destKey, {
      buffer: Buffer.from(entry.buffer),
      contentType: contentType ?? entry.contentType
    })
  }

  async deleteObject(key: string): Promise<void> {
    this.deleteCalls.push(key)
    this.objects.delete(key)
  }

  async listPrefix(prefix: string): Promise<string[]> {
    const cleaned = prefix.replace(/^\/+/, '').replace(/\/+$/, '')
    const matchPrefix = cleaned ? `${cleaned}/` : ''
    return Array.from(this.objects.keys())
      .filter((k) => !matchPrefix || k === cleaned || k.startsWith(matchPrefix))
      .sort()
  }

  async deletePrefix(prefix: string): Promise<number> {
    const keys = await this.listPrefix(prefix)
    for (const k of keys) {
      this.objects.delete(k)
    }
    return keys.length
  }
}

interface ArtifactRow {
  id: string
  accountId: string
  title: string
  description: string | null
  projectTag: string | null
  taskId: string | null
  currentVersionId: string | null
  currentVersionNumber: number
  deletedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

interface VersionRow {
  id: string
  artifactId: string
  accountId: string
  versionNumber: number
  fileName: string
  mimeType: string
  kind: string
  sizeBytes: number
  sha256: string
  storageKey: string
  storageProvider: string
  uploadStatus: string
  uploadExpiresAt: Date | null
  previewStatus: string
  previewStorageKey: string | null
  previewMimeType: string | null
  previewMeta: unknown
  previewError: string | null
  htmlEntryPath: string | null
  htmlBundlePrefix: string | null
  restoredFromVersionId: string | null
  note: string | null
  createdAt: Date
}

interface StorageConfigRow {
  id: string
  accountId: string
  mode: string
  region: string | null
  bucket: string | null
  endpoint: string | null
  keyPrefix: string
  accessKeyIdEnc: string | null
  accessKeySecretEnc: string | null
  createdAt: Date
  updatedAt: Date
}

function createFakePrisma() {
  const accounts = new Set<string>()
  const artifacts = new Map<string, ArtifactRow>()
  const versions = new Map<string, VersionRow>()
  const storageConfigs = new Map<string, StorageConfigRow>()

  const matchVersionWhere = (row: VersionRow, where: Record<string, unknown> | undefined): boolean => {
    if (!where) return true
    if (where.id !== undefined) {
      if (typeof where.id === 'string' && row.id !== where.id) return false
      if (typeof where.id === 'object' && where.id !== null) {
        const cond = where.id as { not?: string; in?: string[] }
        if (cond.not !== undefined && row.id === cond.not) return false
        if (cond.in !== undefined && !cond.in.includes(row.id)) return false
      }
    }
    if (where.accountId !== undefined && row.accountId !== where.accountId) return false
    if (where.artifactId !== undefined && row.artifactId !== where.artifactId) return false
    if (where.storageProvider !== undefined && row.storageProvider !== where.storageProvider) return false
    if (typeof where.uploadStatus === 'string' && row.uploadStatus !== where.uploadStatus) return false
    if (where.uploadStatus && typeof where.uploadStatus === 'object') {
      const condition = where.uploadStatus as { in?: string[] }
      if (condition.in && !condition.in.includes(row.uploadStatus)) return false
    }
    if (where.uploadExpiresAt !== undefined) {
      if (where.uploadExpiresAt === null && row.uploadExpiresAt !== null) return false
      if (where.uploadExpiresAt !== null && row.uploadExpiresAt === null) return false
      if (typeof where.uploadExpiresAt === 'object' && where.uploadExpiresAt !== null) {
        const cond = where.uploadExpiresAt as { gt?: Date; lte?: Date }
        if (cond.gt && (!row.uploadExpiresAt || row.uploadExpiresAt.getTime() <= cond.gt.getTime())) {
          return false
        }
        if (cond.lte && (!row.uploadExpiresAt || row.uploadExpiresAt.getTime() > cond.lte.getTime())) {
          return false
        }
      }
    }
    if (where.artifact && typeof where.artifact === 'object') {
      const art = artifacts.get(row.artifactId)
      const artWhere = where.artifact as { deletedAt?: Date | null; accountId?: string }
      if (!art) return false
      if (artWhere.accountId !== undefined && art.accountId !== artWhere.accountId) return false
      if (artWhere.deletedAt === null && art.deletedAt !== null) return false
    }
    if (Array.isArray(where.OR)) {
      const ok = where.OR.some((branch) => matchVersionWhere(row, branch as Record<string, unknown>))
      if (!ok) return false
    }
    return true
  }

  const fake = {
    storageConfigs,
    artifacts,
    versions,
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(fake),
    $queryRaw: async () => [],
    taskSpriteAccount: {
      upsert: async ({ where }: { where: { userId: string } }) => {
        accounts.add(where.userId)
        return { userId: where.userId }
      }
    },
    taskSpriteLibraryStorageConfig: {
      findUnique: async ({ where }: { where: { accountId: string } }) => {
        return storageConfigs.get(where.accountId) ?? null
      },
      create: async ({ data }: { data: Partial<StorageConfigRow> & { accountId: string } }) => {
        const now = new Date()
        const row: StorageConfigRow = {
          id: `cfg_${randomUUID().slice(0, 8)}`,
          accountId: data.accountId,
          mode: data.mode ?? 'default',
          region: data.region ?? null,
          bucket: data.bucket ?? null,
          endpoint: data.endpoint ?? null,
          keyPrefix: data.keyPrefix ?? '',
          accessKeyIdEnc: data.accessKeyIdEnc ?? null,
          accessKeySecretEnc: data.accessKeySecretEnc ?? null,
          createdAt: now,
          updatedAt: now
        }
        storageConfigs.set(data.accountId, row)
        return row
      },
      update: async ({
        where,
        data
      }: {
        where: { accountId: string }
        data: Partial<StorageConfigRow>
      }) => {
        const existing = storageConfigs.get(where.accountId)
        if (!existing) throw new Error('Config not found')
        const updated: StorageConfigRow = {
          ...existing,
          ...data,
          updatedAt: new Date()
        }
        storageConfigs.set(where.accountId, updated)
        return updated
      },
      upsert: async ({
        where,
        create,
        update
      }: {
        where: { accountId: string }
        create: Partial<StorageConfigRow> & { accountId: string }
        update: Partial<StorageConfigRow>
      }) => {
        const existing = storageConfigs.get(where.accountId)
        if (!existing) {
          return fake.taskSpriteLibraryStorageConfig.create({ data: create })
        }
        return fake.taskSpriteLibraryStorageConfig.update({ where, data: update })
      },
      deleteMany: async ({ where }: { where: { accountId: string } }) => {
        const existed = storageConfigs.delete(where.accountId)
        return { count: existed ? 1 : 0 }
      }
    },
    taskSpriteLibraryArtifact: {
      create: async ({ data }: { data: Partial<ArtifactRow> & { accountId: string; title: string } }) => {
        const now = new Date()
        const row: ArtifactRow = {
          id: randomUUID(),
          accountId: data.accountId,
          title: data.title,
          description: data.description ?? null,
          projectTag: data.projectTag ?? null,
          taskId: data.taskId ?? null,
          currentVersionId: data.currentVersionId ?? null,
          currentVersionNumber: data.currentVersionNumber ?? 0,
          deletedAt: null,
          createdAt: now,
          updatedAt: now
        }
        artifacts.set(row.id, row)
        return row
      },
      findFirst: async ({
        where,
        include
      }: {
        where: { id?: string; accountId?: string; deletedAt?: null }
        include?: { tags?: unknown }
      }) => {
        for (const row of artifacts.values()) {
          if (where.id !== undefined && row.id !== where.id) continue
          if (where.accountId !== undefined && row.accountId !== where.accountId) continue
          if (where.deletedAt === null && row.deletedAt !== null) continue
          return include?.tags ? { ...row, tags: [] } : row
        }
        return null
      },
      updateMany: async ({
        where,
        data
      }: {
        where: { id?: string; accountId?: string; deletedAt?: null }
        data: Partial<ArtifactRow>
      }) => {
        let count = 0
        for (const [id, row] of artifacts.entries()) {
          if (where.id !== undefined && row.id !== where.id) continue
          if (where.accountId !== undefined && row.accountId !== where.accountId) continue
          if (where.deletedAt === null && row.deletedAt !== null) continue
          artifacts.set(id, { ...row, ...data })
          count += 1
        }
        return { count }
      }
    },
    taskSpriteLibraryVersion: {
      create: async ({ data }: { data: Partial<VersionRow> & { artifactId: string; accountId: string } }) => {
        const row: VersionRow = {
          id: randomUUID(),
          artifactId: data.artifactId,
          accountId: data.accountId,
          versionNumber: data.versionNumber ?? 1,
          fileName: data.fileName ?? 'file.bin',
          mimeType: data.mimeType ?? 'application/octet-stream',
          kind: data.kind ?? 'other',
          sizeBytes: data.sizeBytes ?? 0,
          sha256: data.sha256 ?? '',
          storageKey: data.storageKey ?? '',
          storageProvider: data.storageProvider ?? 'default',
          uploadStatus: data.uploadStatus ?? 'uploading',
          uploadExpiresAt: data.uploadExpiresAt ?? null,
          previewStatus: data.previewStatus ?? 'none',
          previewStorageKey: data.previewStorageKey ?? null,
          previewMimeType: data.previewMimeType ?? null,
          previewMeta: data.previewMeta ?? null,
          previewError: data.previewError ?? null,
          htmlEntryPath: data.htmlEntryPath ?? null,
          htmlBundlePrefix: data.htmlBundlePrefix ?? null,
          restoredFromVersionId: data.restoredFromVersionId ?? null,
          note: data.note ?? null,
          createdAt: new Date()
        }
        versions.set(row.id, row)
        return row
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        return versions.get(where.id) ?? null
      },
      findFirst: async ({
        where,
        include,
        orderBy
      }: {
        where: Record<string, unknown>
        include?: { artifact?: unknown }
        orderBy?: { versionNumber?: 'asc' | 'desc' }
      }) => {
        const matched = Array.from(versions.values()).filter((v) => matchVersionWhere(v, where))
        if (orderBy?.versionNumber === 'desc') {
          matched.sort((a, b) => b.versionNumber - a.versionNumber)
        }
        const first = matched[0]
        if (!first) return null
        if (include?.artifact) {
          return { ...first, artifact: artifacts.get(first.artifactId) ?? null }
        }
        return first
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<VersionRow> }) => {
        const existing = versions.get(where.id)
        if (!existing) throw new Error('Version not found')
        const updated = { ...existing, ...data }
        versions.set(where.id, updated)
        return updated
      },
      updateMany: async ({
        where,
        data
      }: {
        where: Record<string, unknown>
        data: Partial<VersionRow>
      }) => {
        let count = 0
        for (const [id, row] of versions.entries()) {
          if (!matchVersionWhere(row, where)) continue
          versions.set(id, { ...row, ...data })
          count += 1
        }
        return { count }
      },
      aggregate: async ({ where }: { where: Record<string, unknown> }) => {
        let sum = 0
        let matched = false
        for (const row of versions.values()) {
          if (!matchVersionWhere(row, where)) continue
          matched = true
          sum += row.sizeBytes
        }
        return { _sum: { sizeBytes: matched ? sum : null } }
      }
    }
  }

  return fake
}

describe('custom OSS direct uploads', () => {
  const config: ResolvedCustomOssConfig = {
    region: 'oss-cn-hangzhou',
    bareRegion: 'cn-hangzhou',
    bucket: 'team-library',
    endpoint: 'https://team-library.oss-cn-hangzhou.aliyuncs.com',
    keyPrefix: 'private/workspace',
    accessKeyId: 'test-access-id',
    accessKeySecret: 'test-access-secret'
  }
  const input = {
    key: 'account/artifacts/abc/v1/report.pdf',
    contentType: 'application/pdf',
    maxBytes: 2_691_802,
    expiresAt: new Date(Date.now() + 60_000)
  }

  it.each([config.endpoint, 'https://oss-cn-hangzhou.aliyuncs.com'])(
    'signs only the reserved prefixed object through the public bucket endpoint (%s)',
    async (endpoint) => {
      const target = await new CustomOssLibraryStorageDriver({ ...config, endpoint }).signDirectUpload(input)
      expect(target?.url).toBe(config.endpoint)
      const key = config.keyPrefix + '/' + input.key
      const fields = target!.fields
      expect(fields.key).toBe(key)
      expect(fields['x-oss-credential']).toMatch(/^test-access-id\/\d{8}\/cn-hangzhou\/oss\/aliyun_v4_request$/)
      expect(fields['x-oss-signature']).toMatch(/^[a-f0-9]{64}$/)
      expect(JSON.stringify(target)).not.toContain(config.accessKeySecret)
      const policy = JSON.parse(Buffer.from(fields.policy, 'base64').toString('utf8'))
      expect(policy.expiration).toBe(input.expiresAt.toISOString())
      expect(policy.conditions).toEqual(expect.arrayContaining([
        { bucket: config.bucket },
        ['eq', '$key', key],
        ['eq', '$content-type', input.contentType],
        ['eq', '$x-oss-forbid-overwrite', 'true'],
        ['content-length-range', 1, input.maxBytes]
      ]))
    }
  )

  it('retains the backend upload route for a custom domain', async () => {
    const driver = new CustomOssLibraryStorageDriver({ ...config, endpoint: 'https://files.example.com' })
    expect(await driver.signDirectUpload(input)).toBeNull()
  })
})

describe('Task Sprite Library storage config, default quota & custom Aliyun OSS', () => {
  const accountId = randomUUID()
  let defaultDriver: InMemoryStorageDriver
  let customDriver: InMemoryStorageDriver
  let capturedCustomConfigs: ResolvedCustomOssConfig[]
  let fakePrisma: ReturnType<typeof createFakePrisma>
  let storageConfig: LibraryStorageConfigService
  let libraryService: TaskSpriteLibraryService

  beforeEach(() => {
    process.env.TASK_SPRITE_LIBRARY_CRYPTO_KEY = 'unit-test-library-crypto-key-32bytes!'
    defaultDriver = new InMemoryStorageDriver('local')
    customDriver = new InMemoryStorageDriver('oss')
    capturedCustomConfigs = []
    fakePrisma = createFakePrisma()

    const defaultStorageService = new LibraryStorageService(defaultDriver)
    storageConfig = new LibraryStorageConfigService(
      fakePrisma as unknown as PrismaClient,
      defaultStorageService,
      (cfg) => {
        capturedCustomConfigs.push(cfg)
        return customDriver
      }
    )
    const previewService = new LibraryPreviewService(
      fakePrisma as unknown as PrismaClient,
      defaultStorageService,
      undefined,
      storageConfig
    )
    libraryService = new TaskSpriteLibraryService(
      fakePrisma as unknown as PrismaClient,
      defaultStorageService,
      previewService,
      storageConfig
    )
  })

  it('rejects single file > 5MB (5MB + 1 byte) in default mode at both initUpload and uploadVersionContent with 413', async () => {
    const oversizedBytes = DEFAULT_LIBRARY_MAX_FILE_BYTES + 1

    await expect(
      libraryService.initUpload(accountId, {
        fileName: 'oversized.pdf',
        sizeBytes: oversizedBytes
      })
    ).rejects.toThrow(PayloadTooLargeException)

    // Client spoofs a tiny sizeBytes at initUpload, then sends 5MB + 1 byte to uploadVersionContent
    const init = await libraryService.initUpload(accountId, {
      fileName: 'spoofed.pdf',
      sizeBytes: 1024
    })
    const oversizedBuffer = Buffer.alloc(oversizedBytes, 0x61)

    await expect(
      libraryService.uploadVersionContent(accountId, init.versionId, oversizedBuffer)
    ).rejects.toThrow(PayloadTooLargeException)

    // Nothing was written to default storage
    expect(defaultDriver.objects.size).toBe(0)
  })

  it('enforces 50MB cumulative quota in default mode (413) and immediately frees quota after deleting an artifact', async () => {
    const chunkSize = DEFAULT_LIBRARY_MAX_FILE_BYTES // exact 5MB
    const fiveMbBuffer = Buffer.alloc(chunkSize, 0x42)
    const uploadedArtifactIds: string[] = []

    // Upload 10 x 5MB = 50MB exactly (all succeed)
    for (let i = 0; i < 10; i++) {
      const init = await libraryService.initUpload(accountId, {
        fileName: `doc-${i}.md`,
        sizeBytes: chunkSize
      })
      await libraryService.uploadVersionContent(accountId, init.versionId, fiveMbBuffer)
      await libraryService.completeUpload(accountId, init.versionId)
      uploadedArtifactIds.push(init.artifactId)
    }

    const fullConfig = await storageConfig.getConfig(accountId)
    expect(fullConfig.defaultQuota.usedBytes).toBe(DEFAULT_LIBRARY_MAX_TOTAL_BYTES)
    expect(fullConfig.defaultQuota.remainingBytes).toBe(0)

    // 11th upload (even 1 byte) fails with 413
    await expect(
      libraryService.initUpload(accountId, {
        fileName: 'overflow.md',
        sizeBytes: 1
      })
    ).rejects.toThrow(PayloadTooLargeException)

    // Delete one 5MB artifact -> quota frees immediately
    await libraryService.deleteArtifact(accountId, uploadedArtifactIds[0])

    const afterDelete = await storageConfig.getConfig(accountId)
    expect(afterDelete.defaultQuota.usedBytes).toBe(DEFAULT_LIBRARY_MAX_TOTAL_BYTES - chunkSize)
    expect(afterDelete.defaultQuota.remainingBytes).toBe(chunkSize)

    // Can upload another 5MB file now
    const retryInit = await libraryService.initUpload(accountId, {
      fileName: 'after-cleanup.md',
      sizeBytes: chunkSize
    })
    await libraryService.uploadVersionContent(accountId, retryInit.versionId, fiveMbBuffer)
    const completed = await libraryService.completeUpload(accountId, retryInit.versionId)
    expect(completed.version.uploadStatus).toBe('ready')
    expect(completed.version.sizeBytes).toBe(chunkSize)
  })

  it('encrypts custom OSS credentials with AES-256-GCM, masks AK, never echoes SK, blocks SSRF endpoints, preserves SK on prefix edit, and wipes on delete', async () => {
    const ak = 'LTAI5t99887766551234'
    const sk = 'SuperSecretAliyunKeyValue987654321'

    // Crypto helper sanity
    const cipher = encryptLibrarySecret(sk)
    expect(cipher.startsWith('v1:')).toBe(true)
    expect(cipher).not.toContain(sk)
    expect(decryptLibrarySecret(cipher)).toBe(sk)
    expect(maskAccessKeyId(ak)).toBe('LTAI****1234')

    // Reject SSRF & non-HTTPS endpoints
    const badEndpoints = [
      'http://my-bucket.oss-cn-hangzhou.aliyuncs.com',
      'https://localhost',
      'https://127.0.0.1',
      'https://10.0.0.1',
      'https://172.16.0.1',
      'https://192.168.1.10',
      'https://169.254.169.254',
      'https://[::1]',
      'https://my-bucket.oss-cn-hangzhou-internal.aliyuncs.com',
      'https://evil.example.com'
    ]
    for (const endpoint of badEndpoints) {
      await expect(
        storageConfig.updateConfig(accountId, {
          mode: 'custom_oss',
          customOss: {
            region: 'cn-hangzhou',
            bucket: 'my-bucket',
            endpoint,
            accessKeyId: ak,
            accessKeySecret: sk
          }
        })
      ).rejects.toThrow(BadRequestException)
    }

    // Save valid custom OSS config
    const saved = await storageConfig.updateConfig(accountId, {
      mode: 'custom_oss',
      customOss: {
        region: 'cn-hangzhou',
        bucket: 'my-team-bucket',
        keyPrefix: '/team-alpha/docs/',
        accessKeyId: ak,
        accessKeySecret: sk
      }
    })

    expect(saved.mode).toBe('custom_oss')
    expect(saved.customOss).toEqual({
      region: 'oss-cn-hangzhou',
      bucket: 'my-team-bucket',
      endpoint: 'https://my-team-bucket.oss-cn-hangzhou.aliyuncs.com',
      keyPrefix: 'team-alpha/docs',
      accessKeyIdMasked: 'LTAI****1234',
      hasAccessKeySecret: true
    })

    // GET response JSON must never contain plaintext AK or SK
    const fetched = await storageConfig.getConfig(accountId)
    const serialized = JSON.stringify(fetched)
    expect(serialized).not.toContain(sk)
    expect(serialized).not.toContain(ak)

    // DB stores AES-256-GCM ciphertext, not plaintext
    const dbRow = fakePrisma.storageConfigs.get(accountId)!
    expect(dbRow.accessKeyIdEnc).toMatch(/^v1:[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
    expect(dbRow.accessKeySecretEnc).toMatch(/^v1:[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
    expect(dbRow.accessKeySecretEnc).not.toContain(sk)
    const originalSkEnc = dbRow.accessKeySecretEnc

    // Updating keyPrefix without resending accessKeySecret preserves stored SK
    const updated = await storageConfig.updateConfig(accountId, {
      mode: 'custom_oss',
      customOss: {
        region: 'oss-cn-hangzhou',
        bucket: 'my-team-bucket',
        keyPrefix: 'team-beta/v2'
      }
    })
    expect(updated.customOss?.keyPrefix).toBe('team-beta/v2')
    expect(updated.customOss?.hasAccessKeySecret).toBe(true)
    expect(fakePrisma.storageConfigs.get(accountId)?.accessKeySecretEnc).toBe(originalSkEnc)

    // Test connection round-trips and deletes the probe object without exposing credentials.
    const okRes = await storageConfig.testConnection(accountId, { useSaved: true })
    expect(okRes).toEqual({ ok: true, message: '阿里云 OSS 连接与读写验证通过' })
    expect(customDriver.putCalls.some((k) => k.startsWith('_task-sprite-probe/'))).toBe(true)
    expect(customDriver.deleteCalls.some((k) => k.startsWith('_task-sprite-probe/'))).toBe(true)
    expect(customDriver.objects.size).toBe(0)

    vi.spyOn(customDriver, 'getObject').mockRejectedValueOnce(
      Object.assign(new Error('Read permission denied'), { code: 'AccessDenied' })
    )
    const readDenied = await storageConfig.testConnection(accountId, { useSaved: true })
    expect(readDenied.ok).toBe(false)
    expect(readDenied.message).toContain('权限不足')
    expect(customDriver.objects.size).toBe(0)

    customDriver.failPutError = new Error(`Upstream failed with secret ${sk}`)
    const failRes = await storageConfig.testConnection(accountId, { useSaved: true })
    expect(failRes.ok).toBe(false)
    expect(failRes.message).not.toContain(sk)
    customDriver.failPutError = null

    // Delete config resets to default and wipes all stored credentials
    const afterDelete = await storageConfig.deleteConfig(accountId)
    expect(afterDelete.mode).toBe('default')
    expect(afterDelete.customOss).toBeNull()
    expect(fakePrisma.storageConfigs.has(accountId)).toBe(false)
  })

  it('allows uploading >5MB (6MB) after switching to custom OSS while preserving download & preview for existing default-storage files', async () => {
    // 1. Upload a markdown file while in default mode
    const defaultMdContent = Buffer.from('# Old Default Doc\n\nStored in default backend.', 'utf8')
    const defaultInit = await libraryService.initUpload(accountId, {
      fileName: 'legacy-default.md',
      sizeBytes: defaultMdContent.length
    })
    await libraryService.uploadVersionContent(accountId, defaultInit.versionId, defaultMdContent)
    const defaultDone = await libraryService.completeUpload(accountId, defaultInit.versionId)
    expect(defaultDone.version.uploadStatus).toBe('ready')
    expect(defaultDriver.objects.size).toBe(1)

    // 2. Switch account to custom Aliyun OSS
    await storageConfig.updateConfig(accountId, {
      mode: 'custom_oss',
      customOss: {
        region: 'cn-shanghai',
        bucket: 'custom-large-files',
        keyPrefix: 'library-prod',
        accessKeyId: 'LTAI5tCustomKey9988',
        accessKeySecret: 'CustomOssSecretKeyValue123456'
      }
    })

    // 3. Upload a 6MB file (>5MB default limit) -> succeeds on custom OSS driver via server proxy PUT
    const sixMbBuffer = Buffer.alloc(6 * 1024 * 1024, 0x5a)
    const customInit = await libraryService.initUpload(accountId, {
      fileName: 'large-design.pdf',
      sizeBytes: sixMbBuffer.length
    })
    expect(customInit.storageMode).toBe('oss')
    expect(customInit.contentUpload.method).toBe('PUT')
    expect(customInit.contentUpload.url).toBe(`/task-sprite/library/uploads/${customInit.versionId}/content`)

    await libraryService.uploadVersionContent(accountId, customInit.versionId, sixMbBuffer)
    const customDone = await libraryService.completeUpload(accountId, customInit.versionId)
    expect(customDone.version.uploadStatus).toBe('ready')
    expect(customDone.version.sizeBytes).toBe(sixMbBuffer.length)
    expect(customDriver.objects.size).toBe(1)
    expect(capturedCustomConfigs[capturedCustomConfigs.length - 1]?.keyPrefix).toBe('library-prod')

    // Custom usage is tracked separately; default quota only counts default-provider versions
    const cfg = await storageConfig.getConfig(accountId)
    expect(cfg.defaultQuota.usedBytes).toBe(defaultMdContent.length)
    expect(cfg.customUsageBytes).toBe(sixMbBuffer.length)

    // 4. Download & preview the OLD default-storage file -> still works seamlessly!
    const oldDownload = await libraryService.downloadOriginal(
      accountId,
      defaultInit.artifactId,
      defaultInit.versionId
    )
    expect(oldDownload.buffer.equals(defaultMdContent)).toBe(true)

    const oldPreview = await libraryService.getVersionPreview(
      accountId,
      defaultInit.artifactId,
      defaultInit.versionId
    )
    expect(oldPreview.type).toBe('json')
    if (oldPreview.type === 'json') {
      expect(oldPreview.payload.content).toBe(defaultMdContent.toString('utf8'))
    }

    // 5. Download the NEW custom-OSS 6MB file -> served from custom OSS driver
    const customDownload = await libraryService.downloadOriginal(
      accountId,
      customInit.artifactId,
      customInit.versionId
    )
    expect(customDownload.sizeBytes).toBe(sixMbBuffer.length)
    expect(customDownload.buffer.equals(sixMbBuffer)).toBe(true)

    // 6. Cross-storage restore: restore legacy default v1 while account is on custom_oss -> copies to custom OSS!
    const restored = await libraryService.restoreVersion(
      accountId,
      defaultInit.artifactId,
      defaultInit.versionId,
      { note: 'Cross-storage restore to custom OSS' }
    )
    expect(restored.version.versionNumber).toBe(2)
    expect(fakePrisma.versions.get(restored.version.id)?.storageProvider).toBe('custom_oss')
    const restoredDownload = await libraryService.downloadOriginal(
      accountId,
      defaultInit.artifactId,
      restored.version.id
    )
    expect(restoredDownload.buffer.equals(defaultMdContent)).toBe(true)
  })

  it('protects active uploads and ready versions from removal or relocation while allowing default mode and credential rotation', async () => {
    const location = { region: 'cn-hangzhou', bucket: 'test-history', keyPrefix: 'current' }
    const credentials = { accessKeyId: 'test-placeholder-id', accessKeySecret: 'test-placeholder-secret' }
    await storageConfig.updateConfig(accountId, { mode: 'custom_oss', customOss: { ...location, ...credentials } })
    const pending = await libraryService.initUpload(accountId, { fileName: 'history.md', sizeBytes: 4 })
    await expect(storageConfig.deleteConfig(accountId)).rejects.toMatchObject({ status: 409 })
    for (const change of [
      { bucket: 'test-other-bucket' }, { keyPrefix: 'new-prefix' },
      { region: 'cn-shanghai' }, { endpoint: 'https://oss-cn-shanghai.aliyuncs.com' }
    ]) {
      await expect(storageConfig.updateConfig(accountId, {
        mode: 'custom_oss', customOss: { ...location, ...change }
      })).rejects.toMatchObject({ status: 409 })
    }

    const rotated = await storageConfig.updateConfig(accountId, {
      mode: 'custom_oss',
      customOss: { ...location, keyPrefix: '/current/', endpoint: 'https://oss-cn-hangzhou.aliyuncs.com/', accessKeySecret: 'test-placeholder-rotated' }
    })
    expect(rotated.customOss?.keyPrefix).toBe('current')
    expect(rotated.customOss?.hasAccessKeySecret).toBe(true)
    await libraryService.uploadVersionContent(accountId, pending.versionId, Buffer.from('data'))
    await libraryService.completeUpload(accountId, pending.versionId)
    await libraryService.deleteArtifact(accountId, pending.artifactId)
    await expect(storageConfig.deleteConfig(accountId)).rejects.toMatchObject({ status: 409 })
    const switched = await storageConfig.updateConfig(accountId, { mode: 'default' })
    expect(switched.mode).toBe('default')
    expect(switched.customOss?.bucket).toBe(location.bucket)
  })

  it('clears and replaces configuration after an upload reservation expires without a ready version', async () => {
    const location = { region: 'cn-hangzhou', bucket: 'test-history', keyPrefix: 'current' }
    const credentials = { accessKeyId: 'test-placeholder-id', accessKeySecret: 'test-placeholder-secret' }
    await storageConfig.updateConfig(accountId, { mode: 'custom_oss', customOss: { ...location, ...credentials } })
    const pending = await libraryService.initUpload(accountId, { fileName: 'expired.md', sizeBytes: 4 })
    await fakePrisma.taskSpriteLibraryVersion.update({ where: { id: pending.versionId }, data: { uploadExpiresAt: new Date(0) } })
    const moved = await storageConfig.updateConfig(accountId, {
      mode: 'custom_oss', customOss: { ...location, keyPrefix: 'next' }
    })
    expect(moved.customOss?.keyPrefix).toBe('next')
    expect(await storageConfig.deleteConfig(accountId)).toMatchObject({ mode: 'default', customOss: null })
  })
})

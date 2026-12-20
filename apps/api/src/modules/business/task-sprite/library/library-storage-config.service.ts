import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
  PayloadTooLargeException
} from '@nestjs/common'
import OSS from 'ali-oss'
import {
  DEFAULT_LIBRARY_MAX_FILE_BYTES,
  DEFAULT_LIBRARY_MAX_TOTAL_BYTES,
  type LibraryCustomOssConfigView,
  type LibraryStorageConfigResponse,
  type LibraryStorageMode,
  type TestLibraryStorageConfigRequest,
  type TestLibraryStorageConfigResponse,
  type UpdateLibraryStorageConfigRequest
} from '@template/contracts'
import { Prisma, type PrismaClient, type TaskSpriteLibraryStorageConfig } from '../../../../generated/prisma/client.js'
import { PRISMA } from '../../../../common/database/prisma.provider.js'
import { signOssUpload, type OssUploadRequest } from '../../../files/oss.provider.js'
import {
  LibraryStorageService,
  type LibraryStorageDriver,
  type StoredObjectData,
  type StoredObjectHead
} from './library-storage.service.js'
import { guessMimeType, MAX_SINGLE_FILE_BYTES } from './library-types.js'

export const TASK_SPRITE_CUSTOM_OSS_DRIVER_FACTORY = Symbol('TASK_SPRITE_CUSTOM_OSS_DRIVER_FACTORY')

export async function lockLibraryStorageAccount(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${accountId}::uuid FOR UPDATE`)
}

export interface ResolvedCustomOssConfig {
  region: string
  bareRegion: string
  bucket: string
  endpoint: string
  keyPrefix: string
  accessKeyId: string
  accessKeySecret: string
}

export type CustomOssDriverFactory = (config: ResolvedCustomOssConfig) => LibraryStorageDriver

const CIPHER_PREFIX = 'v1'
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16
const REGION_BARE_REGEX = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/
const BUCKET_REGEX = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const NUMERIC_OR_HEX_HOST_REGEX = /^(?:\d+|0x[0-9a-f]+)(?:\.(?:\d+|0x[0-9a-f]+))*$/i
const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '-internal.aliyuncs.com'
]

function deriveLibraryCryptoKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const seed =
    env.TASK_SPRITE_LIBRARY_CRYPTO_KEY ||
    env.JWT_SECRET ||
    env.AUTH_SECRET ||
    'task-sprite-dev-fallback-key'
  return createHash('sha256').update(seed, 'utf8').digest()
}

export function encryptLibrarySecret(plaintext: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = deriveLibraryCryptoKey(env)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${CIPHER_PREFIX}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptLibrarySecret(encoded: string, env: NodeJS.ProcessEnv = process.env): string {
  const parts = encoded.split(':')
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new Error('Unsupported encrypted credential format')
  }
  const [, ivHex, tagHex, cipherHex] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const tag = Buffer.from(tagHex, 'hex')
  const encrypted = Buffer.from(cipherHex, 'hex')
  if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) {
    throw new Error('Invalid encrypted credential envelope')
  }
  const key = deriveLibraryCryptoKey(env)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}

export function maskAccessKeyId(ak: string | null | undefined): string {
  if (!ak) return ''
  const trimmed = ak.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 4) return '****'
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
}

export function normalizeOssRegion(raw: unknown): { region: string; bareRegion: string } {
  if (typeof raw !== 'string') {
    throw new BadRequestException('请填写阿里云 OSS Region（例如 cn-hangzhou 或 oss-cn-hangzhou）')
  }
  const trimmed = raw.trim().toLowerCase()
  const bareRegion = trimmed.startsWith('oss-') ? trimmed.slice(4) : trimmed
  if (!bareRegion || !REGION_BARE_REGEX.test(bareRegion)) {
    throw new BadRequestException('阿里云 OSS Region 格式无效（示例：cn-hangzhou 或 oss-cn-hangzhou）')
  }
  return {
    region: `oss-${bareRegion}`,
    bareRegion
  }
}

export function validateOssBucket(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new BadRequestException('请填写阿里云 OSS Bucket 名称')
  }
  const bucket = raw.trim().toLowerCase()
  if (!BUCKET_REGEX.test(bucket)) {
    throw new BadRequestException('Bucket 名称格式无效：仅支持小写字母、数字和短横线，长度 3~63 位且不能以短横线开头或结尾')
  }
  return bucket
}

export function validateOssEndpoint(
  rawEndpoint: unknown,
  bucket: string,
  bareRegion: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (rawEndpoint === undefined || rawEndpoint === null || (typeof rawEndpoint === 'string' && rawEndpoint.trim() === '')) {
    return `https://${bucket}.oss-${bareRegion}.aliyuncs.com`
  }
  if (typeof rawEndpoint !== 'string') {
    throw new BadRequestException('OSS Endpoint 格式无效')
  }
  const trimmed = rawEndpoint.trim()
  if (trimmed.length > 256 || /[\r\n\0\s]/.test(trimmed)) {
    throw new BadRequestException('OSS Endpoint 格式无效')
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new BadRequestException('OSS Endpoint 必须是合法的 HTTPS URL')
  }

  if (url.protocol !== 'https:') {
    throw new BadRequestException('OSS Endpoint 必须使用 https:// 协议')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new BadRequestException('OSS Endpoint 不能包含凭据、查询参数或锚点')
  }
  if (url.pathname && url.pathname !== '/') {
    throw new BadRequestException('OSS Endpoint 不能包含路径，请改用目录前缀（keyPrefix）')
  }
  if (url.port && url.port !== '443') {
    throw new BadRequestException('OSS Endpoint 不支持非标准端口')
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host.includes('[') || host.includes(']')) {
    throw new BadRequestException('OSS Endpoint 禁止使用 IP 地址或非法主机名')
  }
  if (isIP(host) !== 0 || NUMERIC_OR_HEX_HOST_REGEX.test(host)) {
    throw new BadRequestException('OSS Endpoint 禁止使用 IP 字面量地址')
  }
  if (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new BadRequestException('OSS Endpoint 禁止指向本地或内网地址')
  }

  const allowCustomDomain = env.TASK_SPRITE_LIBRARY_ALLOW_CUSTOM_OSS_DOMAIN === 'true'
  if (!host.endsWith('.aliyuncs.com')) {
    if (!allowCustomDomain) {
      throw new BadRequestException('OSS Endpoint 必须为阿里云公网域名（以 .aliyuncs.com 结尾）')
    }
    const labels = host.split('.')
    if (
      labels.length < 2 ||
      labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    ) {
      throw new BadRequestException('OSS Endpoint 域名格式无效')
    }
  }

  return url.origin
}

function ossSdkEndpoint(endpoint: string, bucket: string): string {
  const url = new URL(endpoint)
  const host = url.hostname.toLowerCase()
  if (host.endsWith('.aliyuncs.com') && host.startsWith(`${bucket}.`)) {
    url.hostname = host.slice(bucket.length + 1)
  }
  return url.origin
}

export function sanitizeOssKeyPrefix(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') {
    throw new BadRequestException('目录前缀（keyPrefix）格式无效')
  }
  if (/[\0\r\n\\]/.test(raw) || /[\x00-\x1f\x7f]/.test(raw)) {
    throw new BadRequestException('目录前缀（keyPrefix）包含非法字符')
  }
  const trimmed = raw.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  if (!trimmed) return ''
  if (trimmed.length > 200) {
    throw new BadRequestException('目录前缀（keyPrefix）长度不能超过 200 个字符')
  }
  const parts = trimmed.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new BadRequestException('目录前缀（keyPrefix）不能包含 ..、. 或连续斜杠')
    }
  }
  return parts.join('/')
}

function validateCredentialField(raw: unknown, label: string): string {
  if (typeof raw !== 'string') {
    throw new BadRequestException(`请填写有效的 ${label}`)
  }
  const trimmed = raw.trim()
  if (trimmed.length < 6 || trimmed.length > 128 || /[\s\0\r\n]/.test(trimmed)) {
    throw new BadRequestException(`${label} 长度须在 6~128 位之间且不能包含空白字符`)
  }
  return trimmed
}

function validateLogicalKey(key: string): string {
  const normalized = key.replace(/^\/+/, '')
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.includes('\\') ||
    normalized.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`Invalid storage key: ${key}`)
  }
  return normalized
}

function redactSecrets(message: string, secrets: Array<string | null | undefined>): string {
  let result = message
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      result = result.split(secret).join('[REDACTED]')
    }
  }
  return result.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)
}

function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return Number.isInteger(mb) ? String(mb) : mb.toFixed(2).replace(/\.?0+$/, '')
}

function asRecord(input: unknown, message: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException(message)
  }
  return input as Record<string, unknown>
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: readonly string[], message: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new BadRequestException(`${message}: unexpected field "${key}"`)
    }
  }
}

export class CustomOssLibraryStorageDriver implements LibraryStorageDriver {
  readonly mode = 'oss' as const

  constructor(private readonly config: ResolvedCustomOssConfig) {}

  private withPrefix(key: string): string {
    const safeKey = validateLogicalKey(key)
    return this.config.keyPrefix ? `${this.config.keyPrefix}/${safeKey}` : safeKey
  }

  private stripPrefix(fullKey: string): string {
    if (!this.config.keyPrefix) return fullKey
    const prefixSlash = `${this.config.keyPrefix}/`
    return fullKey.startsWith(prefixSlash) ? fullKey.slice(prefixSlash.length) : fullKey
  }

  private createClient(): OSS {
    const url = new URL(this.config.endpoint)
    const host = url.hostname.toLowerCase()
    const isAliyunHost = host.endsWith('.aliyuncs.com')

    if (isAliyunHost) {
      return new OSS({
        region: this.config.region,
        bucket: this.config.bucket,
        endpoint: ossSdkEndpoint(url.origin, this.config.bucket),
        accessKeyId: this.config.accessKeyId,
        accessKeySecret: this.config.accessKeySecret,
        secure: true,
        authorizationV4: true,
        timeout: 30_000
      })
    }

    return new OSS({
      region: this.config.region,
      bucket: this.config.bucket,
      endpoint: url.origin,
      cname: true,
      accessKeyId: this.config.accessKeyId,
      accessKeySecret: this.config.accessKeySecret,
      secure: true,
      authorizationV4: true,
      timeout: 30_000
    })
  }

  signDirectUpload(input: OssUploadRequest) {
    const { bareRegion, bucket, endpoint, accessKeyId } = this.config
    const regionalHost = `oss-${bareRegion}.aliyuncs.com`
    const bucketEndpoint = `https://${bucket}.${regionalHost}`
    if (endpoint !== bucketEndpoint && endpoint !== `https://${regionalHost}`) return null

    return Promise.resolve(signOssUpload(
      this.createClient(),
      { bucket, region: bareRegion, endpoint: bucketEndpoint, accessKeyId },
      { ...input, key: this.withPrefix(input.key) }
    ))
  }

  async putObject(key: string, data: Buffer, contentType: string): Promise<{ sizeBytes: number }> {
    const fullKey = this.withPrefix(key)
    await this.createClient().put(fullKey, data, { headers: { 'Content-Type': contentType } })
    return { sizeBytes: data.length }
  }

  async getObject(key: string): Promise<StoredObjectData | null> {
    const fullKey = this.withPrefix(key)
    try {
      const result = await this.createClient().get(fullKey)
      const buffer = Buffer.isBuffer(result.content) ? result.content : Buffer.from(result.content)
      const headers = result.res.headers as Record<string, string | undefined>
      return {
        buffer,
        contentType: headers['content-type'] || guessMimeType(key),
        sizeBytes: buffer.length
      }
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'status' in error && (error as { status?: number }).status === 404) {
        return null
      }
      throw error
    }
  }

  async headObject(key: string): Promise<StoredObjectHead | null> {
    const fullKey = this.withPrefix(key)
    try {
      const result = await this.createClient().head(fullKey)
      const headers = result.res.headers as Record<string, string | number | undefined>
      return {
        sizeBytes: Number(headers['content-length'] ?? 0),
        contentType: headers['content-type'] ? String(headers['content-type']) : guessMimeType(key)
      }
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'status' in error && (error as { status?: number }).status === 404) {
        return null
      }
      throw error
    }
  }

  async copyObject(sourceKey: string, destKey: string, contentType?: string): Promise<void> {
    const src = this.withPrefix(sourceKey)
    const dst = this.withPrefix(destKey)
    await this.createClient().copy(
      dst,
      src,
      contentType ? { headers: { 'Content-Type': contentType, 'x-oss-metadata-directive': 'REPLACE' } } : undefined
    )
  }

  async deleteObject(key: string): Promise<void> {
    const fullKey = this.withPrefix(key)
    try {
      await this.createClient().delete(fullKey)
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'status' in error && (error as { status?: number }).status === 404) {
        return
      }
      throw error
    }
  }

  async listPrefix(prefix: string): Promise<string[]> {
    const cleaned = prefix.replace(/^\/+/, '').replace(/\/+$/, '')
    const fullPrefix = cleaned
      ? this.config.keyPrefix
        ? `${this.config.keyPrefix}/${cleaned}`
        : cleaned
      : this.config.keyPrefix
    const client = this.createClient()
    const keys: string[] = []
    let continuationToken: string | undefined
    do {
      const res = await client.listV2(
        {
          prefix: fullPrefix,
          'max-keys': '1000',
          ...(continuationToken ? { 'continuation-token': continuationToken } : {})
        },
        {}
      )
      for (const obj of res.objects ?? []) {
        if (obj.name) {
          keys.push(this.stripPrefix(obj.name))
        }
      }
      continuationToken = res.isTruncated ? res.nextContinuationToken : undefined
    } while (continuationToken)
    return keys.sort()
  }

  async deletePrefix(prefix: string): Promise<number> {
    const logicalKeys = await this.listPrefix(prefix)
    if (logicalKeys.length === 0) return 0
    const client = this.createClient()
    for (const logicalKey of logicalKeys) {
      await client.delete(this.withPrefix(logicalKey))
    }
    return logicalKeys.length
  }
}

@Injectable()
export class LibraryStorageConfigService {
  private readonly driverFactory: CustomOssDriverFactory

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly defaultStorage: LibraryStorageService,
    @Optional() @Inject(TASK_SPRITE_CUSTOM_OSS_DRIVER_FACTORY) customDriverFactory?: CustomOssDriverFactory
  ) {
    this.driverFactory = customDriverFactory ?? ((config) => new CustomOssLibraryStorageDriver(config))
  }

  private async ensureAccount(accountId: string): Promise<void> {
    await this.prisma.taskSpriteAccount.upsert({
      where: { userId: accountId },
      create: { userId: accountId },
      update: {}
    })
  }

  private mapCustomOssView(row: TaskSpriteLibraryStorageConfig | null): LibraryCustomOssConfigView {
    if (!row || !row.region || !row.bucket) {
      return null
    }
    let maskedAk = ''
    if (row.accessKeyIdEnc) {
      try {
        maskedAk = maskAccessKeyId(decryptLibrarySecret(row.accessKeyIdEnc))
      } catch {
        maskedAk = '****'
      }
    }
    const bareRegion = row.region.startsWith('oss-') ? row.region.slice(4) : row.region
    return {
      region: row.region,
      bucket: row.bucket,
      endpoint: row.endpoint || `https://${row.bucket}.oss-${bareRegion}.aliyuncs.com`,
      keyPrefix: row.keyPrefix || '',
      accessKeyIdMasked: maskedAk,
      hasAccessKeySecret: Boolean(row.accessKeySecretEnc)
    }
  }

  private resolveSavedCustomConfig(row: TaskSpriteLibraryStorageConfig | null): ResolvedCustomOssConfig | null {
    if (!row || !row.region || !row.bucket || !row.accessKeyIdEnc || !row.accessKeySecretEnc) {
      return null
    }
    const { region, bareRegion } = normalizeOssRegion(row.region)
    const bucket = validateOssBucket(row.bucket)
    const endpoint = validateOssEndpoint(row.endpoint, bucket, bareRegion)
    const keyPrefix = sanitizeOssKeyPrefix(row.keyPrefix)
    const accessKeyId = decryptLibrarySecret(row.accessKeyIdEnc)
    const accessKeySecret = decryptLibrarySecret(row.accessKeySecretEnc)
    return {
      region,
      bareRegion,
      bucket,
      endpoint,
      keyPrefix,
      accessKeyId,
      accessKeySecret
    }
  }

  async getDefaultQuotaUsage(
    accountId: string,
    excludeVersionId?: string,
    db: Prisma.TransactionClient = this.prisma
  ): Promise<number> {
    const now = new Date()
    const agg = await db.taskSpriteLibraryVersion.aggregate({
      where: {
        accountId,
        storageProvider: 'default',
        artifact: {
          deletedAt: null
        },
        OR: [
          { uploadStatus: 'ready' },
          {
            uploadStatus: 'uploading',
            OR: [{ uploadExpiresAt: null }, { uploadExpiresAt: { gt: now } }]
          }
        ],
        ...(excludeVersionId ? { id: { not: excludeVersionId } } : {})
      },
      _sum: {
        sizeBytes: true
      }
    })
    return Math.max(0, agg._sum.sizeBytes ?? 0)
  }

  async getCustomUsageBytes(accountId: string): Promise<number> {
    const now = new Date()
    const agg = await this.prisma.taskSpriteLibraryVersion.aggregate({
      where: {
        accountId,
        storageProvider: 'custom_oss',
        artifact: {
          deletedAt: null
        },
        OR: [
          { uploadStatus: 'ready' },
          {
            uploadStatus: 'uploading',
            OR: [{ uploadExpiresAt: null }, { uploadExpiresAt: { gt: now } }]
          }
        ]
      },
      _sum: {
        sizeBytes: true
      }
    })
    return Math.max(0, agg._sum.sizeBytes ?? 0)
  }

  async getConfig(accountId: string): Promise<LibraryStorageConfigResponse> {
    const [row, usedBytes, customUsageBytes] = await Promise.all([
      this.prisma.taskSpriteLibraryStorageConfig.findUnique({ where: { accountId } }),
      this.getDefaultQuotaUsage(accountId),
      this.getCustomUsageBytes(accountId)
    ])

    const mode: LibraryStorageMode = row?.mode === 'custom_oss' ? 'custom_oss' : 'default'
    const remainingBytes = Math.max(0, DEFAULT_LIBRARY_MAX_TOTAL_BYTES - usedBytes)

    return {
      mode,
      defaultStorageBackend: this.defaultStorage.mode,
      defaultQuota: {
        usedBytes,
        maxTotalBytes: DEFAULT_LIBRARY_MAX_TOTAL_BYTES,
        maxFileBytes: DEFAULT_LIBRARY_MAX_FILE_BYTES,
        remainingBytes
      },
      customUsageBytes,
      customOss: this.mapCustomOssView(row),
      updatedAt: row ? row.updatedAt.toISOString() : null
    }
  }

  async updateConfig(accountId: string, input: unknown): Promise<LibraryStorageConfigResponse> {
    const obj = asRecord(input, 'Invalid storage config payload')
    rejectUnknownKeys(obj, ['mode', 'customOss'], 'Invalid storage config payload')

    if (obj.mode !== 'default' && obj.mode !== 'custom_oss') {
      throw new BadRequestException('存储模式仅支持 default 或 custom_oss')
    }
    const mode: LibraryStorageMode = obj.mode

    await this.ensureAccount(accountId)
    await this.prisma.$transaction(async (tx) => {
      await lockLibraryStorageAccount(tx, accountId)
      await this.persistConfig(tx, accountId, mode, obj.customOss)
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
    return this.getConfig(accountId)
  }

  private async persistConfig(
    tx: Prisma.TransactionClient,
    accountId: string,
    mode: LibraryStorageMode,
    customPayload: unknown
  ): Promise<void> {
    const existing = await tx.taskSpriteLibraryStorageConfig.findUnique({
      where: { accountId }
    })

    const hasCustomPayload = customPayload !== undefined && customPayload !== null

    if (mode === 'default' && !hasCustomPayload) {
      if (existing) {
        await tx.taskSpriteLibraryStorageConfig.update({
          where: { accountId },
          data: { mode: 'default' }
        })
      } else {
        await tx.taskSpriteLibraryStorageConfig.create({
          data: { accountId, mode: 'default' }
        })
      }
      return
    }

    if (mode === 'custom_oss' && !hasCustomPayload) {
      if (!existing || !existing.region || !existing.bucket || !existing.accessKeyIdEnc || !existing.accessKeySecretEnc) {
        throw new BadRequestException('启用自定义阿里云 OSS 前，请完整填写 Region、Bucket、AccessKey ID 与 AccessKey Secret')
      }
      await tx.taskSpriteLibraryStorageConfig.update({
        where: { accountId },
        data: { mode: 'custom_oss' }
      })
      return
    }

    const customObj = asRecord(customPayload, 'Invalid customOss payload') as NonNullable<
      UpdateLibraryStorageConfigRequest['customOss']
    >
    rejectUnknownKeys(
      customObj as unknown as Record<string, unknown>,
      ['region', 'bucket', 'endpoint', 'keyPrefix', 'accessKeyId', 'accessKeySecret'],
      'Invalid customOss payload'
    )

    const { region, bareRegion } = normalizeOssRegion(customObj.region)
    const bucket = validateOssBucket(customObj.bucket)
    const endpoint = validateOssEndpoint(customObj.endpoint, bucket, bareRegion)
    const keyPrefix = sanitizeOssKeyPrefix(customObj.keyPrefix)

    if (existing?.region && existing.bucket) {
      const previousRegion = normalizeOssRegion(existing.region)
      const previousEndpoint = existing.endpoint || validateOssEndpoint(undefined, existing.bucket, previousRegion.bareRegion)
      if (previousRegion.region !== region || existing.bucket !== bucket || existing.keyPrefix !== keyPrefix ||
          ossSdkEndpoint(previousEndpoint, existing.bucket) !== ossSdkEndpoint(endpoint, bucket)) {
        await this.assertStorageLocationUnused(tx, accountId, 'LIBRARY_STORAGE_LOCATION_IN_USE',
          '历史资料或在途上传仍使用原 OSS 位置，请保留原 Region、Bucket、Endpoint 和目录前缀。')
      }
    }

    const rawAk = typeof customObj.accessKeyId === 'string' ? customObj.accessKeyId.trim() : ''
    const rawSk = typeof customObj.accessKeySecret === 'string' ? customObj.accessKeySecret.trim() : ''

    let accessKeyIdEnc: string | null = existing?.accessKeyIdEnc ?? null
    if (rawAk) {
      const validatedAk = validateCredentialField(rawAk, 'AccessKey ID')
      accessKeyIdEnc = encryptLibrarySecret(validatedAk)
    }

    let accessKeySecretEnc: string | null = existing?.accessKeySecretEnc ?? null
    if (rawSk) {
      const validatedSk = validateCredentialField(rawSk, 'AccessKey Secret')
      accessKeySecretEnc = encryptLibrarySecret(validatedSk)
    }

    if (mode === 'custom_oss' && (!accessKeyIdEnc || !accessKeySecretEnc)) {
      throw new BadRequestException('请填写完整的 AccessKey ID 与 AccessKey Secret')
    }

    await tx.taskSpriteLibraryStorageConfig.upsert({
      where: { accountId },
      create: {
        accountId,
        mode,
        region,
        bucket,
        endpoint,
        keyPrefix,
        accessKeyIdEnc,
        accessKeySecretEnc
      },
      update: {
        mode,
        region,
        bucket,
        endpoint,
        keyPrefix,
        accessKeyIdEnc,
        accessKeySecretEnc
      }
    })
  }

  private async assertStorageLocationUnused(
    tx: Prisma.TransactionClient,
    accountId: string,
    code: string,
    message: string
  ): Promise<void> {
    const customVersions = { accountId, storageProvider: 'custom_oss' }
    // A finalizer must still transition an uploading row to ready. End expired reservations
    // before inspecting references so a delayed finalizer cannot publish against a removed location.
    await tx.taskSpriteLibraryVersion.updateMany({
      where: { ...customVersions, uploadStatus: 'uploading', uploadExpiresAt: { lte: new Date() } },
      data: { uploadStatus: 'aborted', uploadExpiresAt: null }
    })
    // Keep all ready versions, including those of soft-deleted artifacts that may be in public deliveries.
    const reference = await tx.taskSpriteLibraryVersion.findFirst({
      where: { ...customVersions, uploadStatus: { in: ['ready', 'uploading'] } },
      select: { id: true }
    })
    if (reference) throw new ConflictException({ code, message })
  }

  async deleteConfig(accountId: string): Promise<LibraryStorageConfigResponse> {
    await this.prisma.$transaction(async (tx) => {
      await lockLibraryStorageAccount(tx, accountId)
      await this.assertStorageLocationUnused(tx, accountId, 'LIBRARY_STORAGE_CONFIG_IN_USE',
        '历史资料或在途上传仍使用此 OSS 配置。可切回默认云空间并保留配置。')
      await tx.taskSpriteLibraryStorageConfig.deleteMany({ where: { accountId } })
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
    return this.getConfig(accountId)
  }

  async testConnection(accountId: string, input: unknown): Promise<TestLibraryStorageConfigResponse> {
    const obj =
      input === undefined || input === null
        ? {}
        : asRecord(input, 'Invalid storage test payload')
    rejectUnknownKeys(
      obj,
      ['useSaved', 'region', 'bucket', 'endpoint', 'keyPrefix', 'accessKeyId', 'accessKeySecret'],
      'Invalid storage test payload'
    )
    const req = obj as TestLibraryStorageConfigRequest

    const existing = await this.prisma.taskSpriteLibraryStorageConfig.findUnique({
      where: { accountId }
    })

    let candidate: ResolvedCustomOssConfig
    if (req.useSaved && !req.region && !req.bucket) {
      const saved = this.resolveSavedCustomConfig(existing)
      if (!saved) {
        throw new BadRequestException('尚未保存自定义阿里云 OSS 配置，无法测试连接')
      }
      candidate = saved
    } else {
      const rawRegion = req.region ?? existing?.region
      const rawBucket = req.bucket ?? existing?.bucket
      const { region, bareRegion } = normalizeOssRegion(rawRegion)
      const bucket = validateOssBucket(rawBucket)
      const endpoint = validateOssEndpoint(
        req.endpoint !== undefined ? req.endpoint : existing?.endpoint,
        bucket,
        bareRegion
      )
      const keyPrefix = sanitizeOssKeyPrefix(
        req.keyPrefix !== undefined ? req.keyPrefix : existing?.keyPrefix ?? ''
      )

      const rawAk = typeof req.accessKeyId === 'string' ? req.accessKeyId.trim() : ''
      const rawSk = typeof req.accessKeySecret === 'string' ? req.accessKeySecret.trim() : ''

      let accessKeyId: string
      if (rawAk) {
        accessKeyId = validateCredentialField(rawAk, 'AccessKey ID')
      } else if (existing?.accessKeyIdEnc) {
        accessKeyId = decryptLibrarySecret(existing.accessKeyIdEnc)
      } else {
        throw new BadRequestException('请填写 AccessKey ID')
      }

      let accessKeySecret: string
      if (rawSk) {
        accessKeySecret = validateCredentialField(rawSk, 'AccessKey Secret')
      } else if (existing?.accessKeySecretEnc) {
        accessKeySecret = decryptLibrarySecret(existing.accessKeySecretEnc)
      } else {
        throw new BadRequestException('请填写 AccessKey Secret')
      }

      candidate = {
        region,
        bareRegion,
        bucket,
        endpoint,
        keyPrefix,
        accessKeyId,
        accessKeySecret
      }
    }

    const driver = this.driverFactory(candidate)
    const probeKey = `_task-sprite-probe/${randomUUID()}.txt`
    const probeContent = Buffer.from(`task-sprite-oss-probe:${Date.now()}`, 'utf8')
    let wroteProbe = false
    try {
      await driver.putObject(probeKey, probeContent, 'text/plain; charset=utf-8')
      wroteProbe = true
      const readBack = await driver.getObject(probeKey)
      if (!readBack?.buffer.equals(probeContent)) {
        return { ok: false, message: '阿里云 OSS 探针读取失败，请检查 Bucket 的读取权限' }
      }
      await driver.deleteObject(probeKey)
      wroteProbe = false
      return {
        ok: true,
        message: '阿里云 OSS 连接与读写验证通过'
      }
    } catch (error) {
      const errObj = error as { code?: string; status?: number; message?: string }
      const code = typeof errObj?.code === 'string' ? errObj.code : ''
      const status = typeof errObj?.status === 'number' ? errObj.status : undefined
      if (code === 'InvalidAccessKeyId') {
        return { ok: false, message: '阿里云 OSS 鉴权失败：AccessKey ID 无效或不存在' }
      }
      if (code === 'SignatureDoesNotMatch') {
        return { ok: false, message: '阿里云 OSS 鉴权失败：AccessKey Secret 不匹配' }
      }
      if (code === 'NoSuchBucket' || status === 404) {
        return { ok: false, message: '未找到目标 Bucket，请检查 Bucket 名称与 Region 是否一致' }
      }
      if (code === 'AccessDenied' || status === 403) {
        return { ok: false, message: '阿里云 OSS 权限不足：请确认当前 AccessKey 具备该 Bucket 的读写与删除权限' }
      }
      const rawMessage = error instanceof Error ? error.message : String(error)
      const safeDetail = redactSecrets(rawMessage, [candidate.accessKeyId, candidate.accessKeySecret])
      return {
        ok: false,
        message: `阿里云 OSS 连接验证失败：${safeDetail || '网络或配置异常'}`
      }
    } finally {
      if (wroteProbe) {
        await driver.deleteObject(probeKey).catch(() => undefined)
      }
    }
  }

  async assertQuotaForUpload(
    accountId: string,
    mode: LibraryStorageMode,
    incomingBytes: number,
    excludeVersionId?: string,
    db: Prisma.TransactionClient = this.prisma
  ): Promise<{ usedBytes: number; remainingBytes: number }> {
    const safeIncoming = Math.max(0, incomingBytes)

    if (mode === 'default') {
      if (safeIncoming > DEFAULT_LIBRARY_MAX_FILE_BYTES) {
        throw new PayloadTooLargeException(
          '默认云空间单个文件上限为 5MB，当前文件超过限制。可在「存储设置」中配置自有阿里云 OSS 解除限制。'
        )
      }
      const usedBytes = await this.getDefaultQuotaUsage(accountId, excludeVersionId, db)
      if (usedBytes + safeIncoming > DEFAULT_LIBRARY_MAX_TOTAL_BYTES) {
        throw new PayloadTooLargeException(
          `默认云空间总容量上限为 50MB（当前已用 ${formatMb(usedBytes)} MB），无法继续上传。请清理旧资料或在「存储设置」中配置自有阿里云 OSS。`
        )
      }
      return {
        usedBytes,
        remainingBytes: Math.max(0, DEFAULT_LIBRARY_MAX_TOTAL_BYTES - usedBytes)
      }
    }

    if (safeIncoming > MAX_SINGLE_FILE_BYTES) {
      throw new PayloadTooLargeException(
        `单个文件大小超过限制（上限 ${formatMb(MAX_SINGLE_FILE_BYTES)} MB）`
      )
    }

    return {
      usedBytes: 0,
      remainingBytes: MAX_SINGLE_FILE_BYTES
    }
  }

  async resolveStorageForAccount(
    accountId: string,
    db: Prisma.TransactionClient = this.prisma
  ): Promise<{ mode: LibraryStorageMode; driver: LibraryStorageDriver }> {
    const row = await db.taskSpriteLibraryStorageConfig.findUnique({
      where: { accountId }
    })
    if (row?.mode === 'custom_oss') {
      const resolved = this.resolveSavedCustomConfig(row)
      if (!resolved) {
        throw new BadRequestException('自定义阿里云 OSS 配置不完整，请前往「存储设置」重新配置或切回默认云空间')
      }
      return {
        mode: 'custom_oss',
        driver: this.driverFactory(resolved)
      }
    }
    return {
      mode: 'default',
      driver: this.defaultStorage
    }
  }

  async resolveStorageForVersion(
    accountId: string,
    storageProvider: string | null | undefined
  ): Promise<LibraryStorageDriver> {
    if (storageProvider === 'custom_oss') {
      const row = await this.prisma.taskSpriteLibraryStorageConfig.findUnique({
        where: { accountId }
      })
      const resolved = this.resolveSavedCustomConfig(row)
      if (!resolved) {
        throw new BadRequestException(
          '自定义阿里云 OSS 配置已清除或不完整，无法访问该历史文件，请重新配置原 Bucket 凭据'
        )
      }
      return this.driverFactory(resolved)
    }
    return this.defaultStorage
  }
}

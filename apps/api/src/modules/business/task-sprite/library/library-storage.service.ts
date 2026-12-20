import { mkdir, readdir, readFile, rm, stat, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { Inject, Injectable, Optional } from '@nestjs/common'
import OSS from 'ali-oss'
import { OssProvider } from '../../../files/oss.provider.js'
import { guessMimeType } from './library-types.js'

export const TASK_SPRITE_LIBRARY_STORAGE_DRIVER = Symbol('TASK_SPRITE_LIBRARY_STORAGE_DRIVER')

export interface StoredObjectData {
  buffer: Buffer
  contentType?: string
  sizeBytes: number
}

export interface StoredObjectHead {
  sizeBytes: number
  contentType?: string
}

export interface LibraryStorageDriver {
  readonly mode: 'local' | 'oss'
  putObject(key: string, data: Buffer, contentType: string): Promise<{ sizeBytes: number }>
  getObject(key: string): Promise<StoredObjectData | null>
  headObject(key: string): Promise<StoredObjectHead | null>
  copyObject(sourceKey: string, destKey: string, contentType?: string): Promise<void>
  deleteObject(key: string): Promise<void>
  deletePrefix(prefix: string): Promise<number>
  listPrefix(prefix: string): Promise<string[]>
  signDirectUpload?(input: {
    key: string
    contentType: string
    maxBytes: number
    expiresAt: Date
  }): Promise<{ url: string; fields: Record<string, string> }> | null
}

function validateStorageKey(key: string): string {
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

export class LocalLibraryStorageDriver implements LibraryStorageDriver {
  readonly mode = 'local' as const
  private readonly baseDir: string

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir)
  }

  private resolveKey(key: string): string {
    const safeKey = validateStorageKey(key)
    const fullPath = resolve(this.baseDir, safeKey)
    if (fullPath !== this.baseDir && !fullPath.startsWith(this.baseDir + sep)) {
      throw new Error('Storage path escapes base directory')
    }
    return fullPath
  }

  async putObject(key: string, data: Buffer, _contentType: string): Promise<{ sizeBytes: number }> {
    const target = this.resolveKey(key)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data)
    return { sizeBytes: data.length }
  }

  async getObject(key: string): Promise<StoredObjectData | null> {
    const target = this.resolveKey(key)
    try {
      const buffer = await readFile(target)
      return { buffer, contentType: guessMimeType(key), sizeBytes: buffer.length }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'EISDIR') return null
      throw error
    }
  }

  async headObject(key: string): Promise<StoredObjectHead | null> {
    const target = this.resolveKey(key)
    try {
      const info = await stat(target)
      if (!info.isFile()) return null
      return { sizeBytes: info.size, contentType: guessMimeType(key) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw error
    }
  }

  async copyObject(sourceKey: string, destKey: string): Promise<void> {
    const src = this.resolveKey(sourceKey)
    const dst = this.resolveKey(destKey)
    await mkdir(dirname(dst), { recursive: true })
    await copyFile(src, dst)
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolveKey(key)
    try {
      await rm(target, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
    }
  }

  async listPrefix(prefix: string): Promise<string[]> {
    const cleaned = prefix.replace(/^\/+/, '').replace(/\/+$/, '')
    const root = cleaned ? this.resolveKey(cleaned) : this.baseDir
    const results: string[] = []
    const walk = async (dir: string, relBase: string): Promise<void> => {
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
        throw error
      }
      for (const entry of entries) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full, rel)
        } else if (entry.isFile()) {
          results.push(rel)
        }
      }
    }
    await walk(root, cleaned)
    return results.sort()
  }

  async deletePrefix(prefix: string): Promise<number> {
    const cleaned = prefix.replace(/^\/+/, '').replace(/\/+$/, '')
    if (!cleaned) return 0
    const keys = await this.listPrefix(cleaned)
    const dir = this.resolveKey(cleaned)
    await rm(dir, { recursive: true, force: true })
    return keys.length
  }
}

export function hasRealOssEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const { OSS_REGION, OSS_BUCKET, OSS_ENDPOINT, OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET } = env
  const values = [OSS_REGION, OSS_BUCKET, OSS_ENDPOINT, OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET]
  if (values.some((v) => !v || v.startsWith('replace-with-'))) return false
  try {
    const parsed = new URL(OSS_ENDPOINT!)
    return parsed.protocol === 'https:' && parsed.hostname.startsWith(`${OSS_BUCKET}.`)
  } catch {
    return false
  }
}

export class OssLibraryStorageDriver implements LibraryStorageDriver {
  readonly mode = 'oss' as const

  constructor(private readonly ossProvider: OssProvider) {}

  private createClient(): OSS {
    const {
      OSS_REGION: region,
      OSS_BUCKET: bucket,
      OSS_ENDPOINT: endpoint,
      OSS_ACCESS_KEY_ID: accessKeyId,
      OSS_ACCESS_KEY_SECRET: accessKeySecret
    } = process.env
    if (!region || !bucket || !endpoint || !accessKeyId || !accessKeySecret) {
      throw new Error('OSS configuration is required')
    }
    const url = new URL(endpoint)
    const sdkEndpoint = new URL(url.origin)
    sdkEndpoint.hostname = url.hostname.slice(bucket.length + 1)
    return new OSS({
      region,
      bucket,
      endpoint: sdkEndpoint.origin,
      accessKeyId,
      accessKeySecret,
      secure: true,
      authorizationV4: true
    })
  }

  async putObject(key: string, data: Buffer, contentType: string): Promise<{ sizeBytes: number }> {
    const safeKey = validateStorageKey(key)
    await this.createClient().put(safeKey, data, { headers: { 'Content-Type': contentType } })
    return { sizeBytes: data.length }
  }

  async getObject(key: string): Promise<StoredObjectData | null> {
    const safeKey = validateStorageKey(key)
    try {
      const result = await this.createClient().get(safeKey)
      const buffer = Buffer.isBuffer(result.content) ? result.content : Buffer.from(result.content)
      const headers = result.res.headers as Record<string, string | undefined>
      return {
        buffer,
        contentType: headers['content-type'] || guessMimeType(safeKey),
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
    const safeKey = validateStorageKey(key)
    const info = await this.ossProvider.head(safeKey)
    if (!info) return null
    return { sizeBytes: info.size, contentType: info.contentType }
  }

  async copyObject(sourceKey: string, destKey: string, contentType?: string): Promise<void> {
    const safeSrc = validateStorageKey(sourceKey)
    const safeDst = validateStorageKey(destKey)
    await this.createClient().copy(
      safeDst,
      safeSrc,
      contentType ? { headers: { 'Content-Type': contentType, 'x-oss-metadata-directive': 'REPLACE' } } : undefined
    )
  }

  async deleteObject(key: string): Promise<void> {
    const safeKey = validateStorageKey(key)
    try {
      await this.createClient().delete(safeKey)
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'status' in error && (error as { status?: number }).status === 404) {
        return
      }
      throw error
    }
  }

  async listPrefix(prefix: string): Promise<string[]> {
    const cleaned = prefix.replace(/^\/+/, '')
    const client = this.createClient()
    const keys: string[] = []
    let continuationToken: string | undefined
    do {
      const res = await client.listV2({
        prefix: cleaned,
        'max-keys': '1000',
        ...(continuationToken ? { 'continuation-token': continuationToken } : {})
      }, {})
      for (const obj of res.objects ?? []) {
        if (obj.name) keys.push(obj.name)
      }
      continuationToken = res.isTruncated ? res.nextContinuationToken : undefined
    } while (continuationToken)
    return keys.sort()
  }

  async deletePrefix(prefix: string): Promise<number> {
    const keys = await this.listPrefix(prefix)
    if (keys.length === 0) return 0
    const client = this.createClient()
    for (const key of keys) {
      await client.delete(key)
    }
    return keys.length
  }

  async signDirectUpload(input: {
    key: string
    contentType: string
    maxBytes: number
    expiresAt: Date
  }): Promise<{ url: string; fields: Record<string, string> }> {
    return this.ossProvider.signUpload({ ...input, key: validateStorageKey(input.key) })
  }
}

export function createLibraryStorageDriverFromEnv(
  ossProvider: OssProvider,
  env: NodeJS.ProcessEnv = process.env
): LibraryStorageDriver {
  const configured = env.TASK_SPRITE_LIBRARY_STORAGE?.trim().toLowerCase()
  if (configured === 'oss' || (!configured && hasRealOssEnv(env))) {
    return new OssLibraryStorageDriver(ossProvider)
  }
  const localDir = env.TASK_SPRITE_LIBRARY_LOCAL_DIR?.trim() || join(tmpdir(), 'task-sprite-library-storage')
  return new LocalLibraryStorageDriver(localDir)
}

@Injectable()
export class LibraryStorageService implements LibraryStorageDriver {
  private readonly driver: LibraryStorageDriver

  constructor(
    @Optional() @Inject(TASK_SPRITE_LIBRARY_STORAGE_DRIVER) customDriver?: LibraryStorageDriver,
    @Optional() @Inject(OssProvider) ossProvider?: OssProvider
  ) {
    this.driver = customDriver ?? createLibraryStorageDriverFromEnv(ossProvider ?? new OssProvider(), process.env)
  }

  get mode(): 'local' | 'oss' {
    return this.driver.mode
  }

  putObject(key: string, data: Buffer, contentType: string): Promise<{ sizeBytes: number }> {
    return this.driver.putObject(key, data, contentType)
  }

  getObject(key: string): Promise<StoredObjectData | null> {
    return this.driver.getObject(key)
  }

  headObject(key: string): Promise<StoredObjectHead | null> {
    return this.driver.headObject(key)
  }

  copyObject(sourceKey: string, destKey: string, contentType?: string): Promise<void> {
    return this.driver.copyObject(sourceKey, destKey, contentType)
  }

  deleteObject(key: string): Promise<void> {
    return this.driver.deleteObject(key)
  }

  deletePrefix(prefix: string): Promise<number> {
    return this.driver.deletePrefix(prefix)
  }

  listPrefix(prefix: string): Promise<string[]> {
    return this.driver.listPrefix(prefix)
  }

  signDirectUpload(input: {
    key: string
    contentType: string
    maxBytes: number
    expiresAt: Date
  }): Promise<{ url: string; fields: Record<string, string> }> | null {
    if (!this.driver.signDirectUpload) return null
    return this.driver.signDirectUpload(input)
  }
}

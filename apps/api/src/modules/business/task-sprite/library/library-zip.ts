import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { BadRequestException } from '@nestjs/common'
import { MAX_BUNDLE_FILE_COUNT, MAX_BUNDLE_TOTAL_BYTES, normalizeBundleRelativePath } from './library-types.js'

const EOCD_SIG = 0x06054b50
const CENTRAL_DIR_SIG = 0x02014b50
const LOCAL_HEADER_SIG = 0x04034b50
const UNIX_FILE_TYPE_MASK = 0o170000
const UNIX_SYMLINK_MODE = 0o120000

export interface ZipEntry {
  name: string
  data: Buffer
}

export interface ReadZipOptions {
  maxEntries?: number
  maxTotalBytes?: number
  maxEntryBytes?: number
  strictBundlePaths?: boolean
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function findEocd(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557)
  for (let offset = buf.length - 22; offset >= minOffset; offset--) {
    if (buf.readUInt32LE(offset) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(offset + 20)
      if (offset + 22 + commentLen === buf.length) return offset
    }
  }
  return -1
}

/**
 * Reads entries from a ZIP buffer safely:
 * - Rejects symlinks (Unix mode 0o120000)
 * - Rejects Zip Slip / path traversal when strictBundlePaths is enabled (or raw `..` / absolute paths always)
 * - Protects against zip bombs via maxEntries, maxEntryBytes, maxTotalBytes, and inflate maxOutputLength
 */
export function readZipBuffer(buf: Buffer, options: ReadZipOptions = {}): ZipEntry[] {
  const maxEntries = options.maxEntries ?? MAX_BUNDLE_FILE_COUNT
  const maxTotalBytes = options.maxTotalBytes ?? MAX_BUNDLE_TOTAL_BYTES
  const maxEntryBytes = options.maxEntryBytes ?? maxTotalBytes
  const strictBundlePaths = options.strictBundlePaths ?? true

  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new BadRequestException('Invalid ZIP archive')
  }
  const eocdOffset = findEocd(buf)
  if (eocdOffset < 0) {
    throw new BadRequestException('Invalid ZIP archive: missing end of central directory')
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16)

  if (
    totalEntries === 0xffff ||
    centralDirSize === 0xffffffff ||
    centralDirOffset === 0xffffffff
  ) {
    throw new BadRequestException('ZIP64 archives are not supported')
  }
  if (centralDirOffset + centralDirSize > buf.length) {
    throw new BadRequestException('Corrupted ZIP central directory')
  }

  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let cursor = centralDirOffset
  let totalUncompressed = 0

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== CENTRAL_DIR_SIG) {
      throw new BadRequestException('Corrupted ZIP central directory entry')
    }
    const versionMadeBy = buf.readUInt16LE(cursor + 4)
    const flags = buf.readUInt16LE(cursor + 8)
    const method = buf.readUInt16LE(cursor + 10)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const externalAttrs = buf.readUInt32LE(cursor + 38)
    const localHeaderOffset = buf.readUInt32LE(cursor + 42)

    if ((flags & 0x1) !== 0) {
      throw new BadRequestException('Encrypted ZIP archives are not supported')
    }
    if (cursor + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new BadRequestException('Truncated ZIP central directory entry')
    }

    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    // Reject Unix symlinks regardless of filename
    const hostOs = versionMadeBy >>> 8
    const unixMode = (externalAttrs >>> 16) & UNIX_FILE_TYPE_MASK
    if ((hostOs === 3 || unixMode !== 0) && unixMode === UNIX_SYMLINK_MODE) {
      throw new BadRequestException(`Symlinks are not allowed in ZIP archive: ${rawName}`)
    }

    // Ignore macOS metadata artifacts and pure directory entries
    if (rawName.startsWith('__MACOSX/') || rawName.endsWith('/')) {
      continue
    }

    const normalizedName = strictBundlePaths
      ? normalizeBundleRelativePath(rawName)
      : normalizeZipInternalPath(rawName)

    if (entries.length >= maxEntries) {
      throw new BadRequestException(`ZIP archive exceeds maximum entry count (${maxEntries})`)
    }
    if (uncompressedSize > maxEntryBytes) {
      throw new BadRequestException(`ZIP entry exceeds maximum file size: ${normalizedName}`)
    }
    if (seen.has(normalizedName)) {
      throw new BadRequestException(`Duplicate entry in ZIP archive: ${normalizedName}`)
    }
    seen.add(normalizedName)

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== LOCAL_HEADER_SIG) {
      throw new BadRequestException(`Corrupted ZIP local header: ${normalizedName}`)
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buf.length) {
      throw new BadRequestException(`Truncated ZIP entry data: ${normalizedName}`)
    }

    const compressed = buf.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === 0) {
      data = Buffer.from(compressed)
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: maxEntryBytes })
      } catch {
        throw new BadRequestException(`Failed to decompress ZIP entry or size limit exceeded: ${normalizedName}`)
      }
    } else {
      throw new BadRequestException(`Unsupported ZIP compression method (${method}) for ${normalizedName}`)
    }

    totalUncompressed += data.length
    if (totalUncompressed > maxTotalBytes) {
      throw new BadRequestException(`ZIP archive exceeds maximum total uncompressed size (${maxTotalBytes} bytes)`)
    }

    entries.push({ name: normalizedName, data })
  }

  return entries
}

function normalizeZipInternalPath(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = cleaned.split('/')
  if (!cleaned || parts.some((p) => !p || p === '.' || p === '..')) {
    throw new BadRequestException(`Unsafe ZIP entry path: ${rawPath}`)
  }
  return parts.join('/')
}

export interface CreateZipEntryInput {
  name: string
  data: Buffer | string
  /** Optional raw Unix mode bits in upper 16 bits of external attributes (for tests e.g. symlink test). */
  unixMode?: number
  /** Skip path validation only for negative security tests. */
  allowUnsafeNameForTest?: boolean
}

/**
 * Creates a standard uncompressed/deflated ZIP archive buffer.
 */
export function createZipBuffer(entries: readonly CreateZipEntryInput[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = entry.allowUnsafeNameForTest ? entry.name : normalizeZipInternalPath(entry.name)
    const nameBuf = Buffer.from(name, 'utf8')
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const compressed = deflateRawSync(rawData)
    const useDeflate = compressed.length < rawData.length
    const payload = useDeflate ? compressed : rawData
    const method = useDeflate ? 8 : 0
    const checksum = crc32(rawData)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(LOCAL_HEADER_SIG, 0)
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 flag
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(rawData.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, payload)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(CENTRAL_DIR_SIG, 0)
    centralHeader.writeUInt16LE((3 << 8) | 20, 4) // Unix + v2.0
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(payload.length, 20)
    centralHeader.writeUInt32LE(rawData.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    const unixMode = entry.unixMode ?? 0o100644
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + payload.length
  }

  const centralDirSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(EOCD_SIG, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

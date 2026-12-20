import { BadRequestException } from '@nestjs/common'
import type {
  CompleteLibraryUploadRequest,
  CreateLibraryDeliveryRequest,
  InitLibraryUploadRequest,
  LibraryArtifactKind,
  LibraryDeliveryScopeType,
  LibraryUploadMode,
  RestoreLibraryVersionRequest,
  UpdateLibraryArtifactRequest
} from '@template/contracts'
import {
  MAX_BUNDLE_FILE_COUNT,
  MAX_SINGLE_FILE_BYTES,
  normalizeBundleRelativePath,
  normalizeMimeType,
  sanitizeFileName
} from './library-types.js'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TASK_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/
const SHA256_REGEX = /^[0-9a-f]{64}$/i
const VALID_KINDS = new Set<LibraryArtifactKind>(['docx', 'xlsx', 'pptx', 'pdf', 'image', 'markdown', 'html', 'other'])
const VALID_UPLOAD_MODES = new Set<LibraryUploadMode>(['single', 'html_zip', 'html_files'])
const VALID_SCOPE_TYPES = new Set<LibraryDeliveryScopeType>(['single', 'selection', 'project'])

function asRecord(input: unknown, message: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException(message)
  }
  return input as Record<string, unknown>
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: readonly string[], message: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new BadRequestException(`${message}: unexpected field "${key}"`)
  }
}

export function assertUuid(value: unknown, label = 'ID'): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new BadRequestException(`Invalid ${label}`)
  }
  return value
}

export function validateTagName(input: unknown): string {
  const obj = asRecord(input, 'Invalid tag payload')
  rejectUnknownKeys(obj, ['name'], 'Invalid tag payload')
  if (typeof obj.name !== 'string') throw new BadRequestException('Tag name is required')
  const trimmed = obj.name.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed) || [...trimmed].length > 32) {
    throw new BadRequestException('Tag name must be 1 to 32 characters without line breaks')
  }
  return trimmed
}

export function validateOptionalProjectTag(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new BadRequestException('Invalid projectTag')
  const trimmed = value.trim()
  if (/[\r\n\0]/.test(trimmed) || [...trimmed].length > 40) {
    throw new BadRequestException('projectTag must be at most 40 characters without line breaks')
  }
  return trimmed || null
}

export function validateOptionalTaskId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !TASK_ID_REGEX.test(value)) {
    throw new BadRequestException('Invalid taskId')
  }
  return value
}

export function validateOptionalDescription(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new BadRequestException('Invalid description')
  const trimmed = value.trim()
  if ([...trimmed].length > 2000) throw new BadRequestException('Description must be at most 2000 characters')
  return trimmed || null
}

export function validateOptionalTagIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 50) throw new BadRequestException('Invalid tagIds')
  const unique = new Set<string>()
  for (const item of value) {
    unique.add(assertUuid(item, 'tagId'))
  }
  return Array.from(unique)
}

export function validateArtifactTitle(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Artifact title is required')
  const trimmed = value.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed) || [...trimmed].length > 160) {
    throw new BadRequestException('Artifact title must be 1 to 160 characters without line breaks')
  }
  return trimmed
}

export function validateUpdateArtifactRequest(input: unknown): UpdateLibraryArtifactRequest {
  const obj = asRecord(input, 'Invalid artifact update payload')
  rejectUnknownKeys(obj, ['title', 'description', 'projectTag', 'taskId', 'tagIds'], 'Invalid artifact update payload')
  const result: UpdateLibraryArtifactRequest = {}
  if (obj.title !== undefined) result.title = validateArtifactTitle(obj.title)
  if (obj.description !== undefined) result.description = validateOptionalDescription(obj.description)
  if (obj.projectTag !== undefined) result.projectTag = validateOptionalProjectTag(obj.projectTag)
  if (obj.taskId !== undefined) result.taskId = validateOptionalTaskId(obj.taskId)
  if (obj.tagIds !== undefined) result.tagIds = validateOptionalTagIds(obj.tagIds)
  return result
}

export function validateInitUploadRequest(input: unknown): InitLibraryUploadRequest {
  const obj = asRecord(input, 'Invalid upload init payload')
  rejectUnknownKeys(
    obj,
    [
      'artifactId',
      'title',
      'description',
      'projectTag',
      'taskId',
      'tagIds',
      'fileName',
      'mimeType',
      'kind',
      'sizeBytes',
      'uploadMode',
      'htmlEntryPath',
      'assets',
      'note'
    ],
    'Invalid upload init payload'
  )

  const artifactId = obj.artifactId !== undefined ? assertUuid(obj.artifactId, 'artifactId') : undefined
  if (typeof obj.fileName !== 'string') throw new BadRequestException('fileName is required')
  const fileName = sanitizeFileName(obj.fileName)

  const title = obj.title !== undefined ? validateArtifactTitle(obj.title) : undefined
  const description = validateOptionalDescription(obj.description)
  const projectTag = validateOptionalProjectTag(obj.projectTag)
  const taskId = validateOptionalTaskId(obj.taskId)
  const tagIds = validateOptionalTagIds(obj.tagIds)

  let mimeType: string | undefined
  if (obj.mimeType !== undefined) {
    const normalized = normalizeMimeType(obj.mimeType as string)
    if (!normalized) throw new BadRequestException('Invalid mimeType')
    mimeType = normalized
  }

  let kind: LibraryArtifactKind | undefined
  if (obj.kind !== undefined) {
    if (typeof obj.kind !== 'string' || !VALID_KINDS.has(obj.kind as LibraryArtifactKind)) {
      throw new BadRequestException('Invalid artifact kind')
    }
    kind = obj.kind as LibraryArtifactKind
  }

  let sizeBytes: number | undefined
  if (obj.sizeBytes !== undefined) {
    if (typeof obj.sizeBytes !== 'number' || !Number.isInteger(obj.sizeBytes) || obj.sizeBytes < 1 || obj.sizeBytes > MAX_SINGLE_FILE_BYTES) {
      throw new BadRequestException(`sizeBytes must be an integer between 1 and ${MAX_SINGLE_FILE_BYTES}`)
    }
    sizeBytes = obj.sizeBytes
  }

  let uploadMode: LibraryUploadMode = 'single'
  if (obj.uploadMode !== undefined) {
    if (typeof obj.uploadMode !== 'string' || !VALID_UPLOAD_MODES.has(obj.uploadMode as LibraryUploadMode)) {
      throw new BadRequestException('Invalid uploadMode')
    }
    uploadMode = obj.uploadMode as LibraryUploadMode
  }

  let htmlEntryPath: string | undefined
  if (obj.htmlEntryPath !== undefined) {
    htmlEntryPath = normalizeBundleRelativePath(obj.htmlEntryPath as string)
  }

  let assets: InitLibraryUploadRequest['assets']
  if (obj.assets !== undefined) {
    if (!Array.isArray(obj.assets) || obj.assets.length > MAX_BUNDLE_FILE_COUNT) {
      throw new BadRequestException(`assets must be an array with at most ${MAX_BUNDLE_FILE_COUNT} entries`)
    }
    assets = obj.assets.map((raw) => {
      const item = asRecord(raw, 'Invalid upload asset entry')
      rejectUnknownKeys(item, ['path', 'mimeType', 'sizeBytes'], 'Invalid upload asset entry')
      const safePath = normalizeBundleRelativePath(item.path as string)
      const assetMime = item.mimeType !== undefined ? normalizeMimeType(item.mimeType as string) ?? undefined : undefined
      let assetSize: number | undefined
      if (item.sizeBytes !== undefined) {
        if (typeof item.sizeBytes !== 'number' || !Number.isInteger(item.sizeBytes) || item.sizeBytes < 0 || item.sizeBytes > MAX_SINGLE_FILE_BYTES) {
          throw new BadRequestException('Invalid asset sizeBytes')
        }
        assetSize = item.sizeBytes
      }
      return { path: safePath, mimeType: assetMime, sizeBytes: assetSize }
    })
  }

  let note: string | null | undefined
  if (obj.note !== undefined) {
    if (obj.note === null) {
      note = null
    } else if (typeof obj.note === 'string') {
      const trimmed = obj.note.trim()
      if ([...trimmed].length > 500) throw new BadRequestException('Version note must be at most 500 characters')
      note = trimmed || null
    } else {
      throw new BadRequestException('Invalid note')
    }
  }

  return {
    artifactId,
    title,
    description,
    projectTag,
    taskId,
    tagIds,
    fileName,
    mimeType,
    kind,
    sizeBytes,
    uploadMode,
    htmlEntryPath,
    assets,
    note
  }
}

export function validateCompleteUploadRequest(input: unknown): CompleteLibraryUploadRequest {
  if (input === undefined || input === null || (typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0)) {
    return {}
  }
  const obj = asRecord(input, 'Invalid upload complete payload')
  rejectUnknownKeys(obj, ['sha256', 'htmlEntryPath'], 'Invalid upload complete payload')
  const result: CompleteLibraryUploadRequest = {}
  if (obj.sha256 !== undefined) {
    if (typeof obj.sha256 !== 'string' || !SHA256_REGEX.test(obj.sha256)) {
      throw new BadRequestException('Invalid sha256 digest')
    }
    result.sha256 = obj.sha256.toLowerCase()
  }
  if (obj.htmlEntryPath !== undefined) {
    result.htmlEntryPath = normalizeBundleRelativePath(obj.htmlEntryPath as string)
  }
  return result
}

export function validateRestoreVersionRequest(input: unknown): RestoreLibraryVersionRequest {
  if (input === undefined || input === null || (typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0)) {
    return {}
  }
  const obj = asRecord(input, 'Invalid restore payload')
  rejectUnknownKeys(obj, ['note'], 'Invalid restore payload')
  if (obj.note === undefined) return {}
  if (obj.note === null) return { note: null }
  if (typeof obj.note !== 'string') throw new BadRequestException('Invalid restore note')
  const trimmed = obj.note.trim()
  if ([...trimmed].length > 500) throw new BadRequestException('Restore note must be at most 500 characters')
  return { note: trimmed || null }
}

export function validateCreateDeliveryRequest(input: unknown): CreateLibraryDeliveryRequest {
  const obj = asRecord(input, 'Invalid delivery payload')
  rejectUnknownKeys(obj, ['title', 'note', 'scopeType', 'projectTag', 'items'], 'Invalid delivery payload')

  if (typeof obj.title !== 'string') throw new BadRequestException('Delivery title is required')
  const title = obj.title.trim()
  if (!title || /[\r\n\0]/.test(title) || [...title].length > 120) {
    throw new BadRequestException('Delivery title must be 1 to 120 characters without line breaks')
  }

  let note: string | null | undefined
  if (obj.note !== undefined) {
    if (obj.note === null) {
      note = null
    } else if (typeof obj.note === 'string') {
      const trimmed = obj.note.trim()
      if ([...trimmed].length > 2000) throw new BadRequestException('Delivery note must be at most 2000 characters')
      note = trimmed || null
    } else {
      throw new BadRequestException('Invalid delivery note')
    }
  }

  if (typeof obj.scopeType !== 'string' || !VALID_SCOPE_TYPES.has(obj.scopeType as LibraryDeliveryScopeType)) {
    throw new BadRequestException('scopeType must be single, selection, or project')
  }
  const scopeType = obj.scopeType as LibraryDeliveryScopeType
  const projectTag = validateOptionalProjectTag(obj.projectTag)

  let items: CreateLibraryDeliveryRequest['items']
  if (obj.items !== undefined) {
    if (!Array.isArray(obj.items) || obj.items.length > 200) {
      throw new BadRequestException('items must be an array of at most 200 entries')
    }
    const seen = new Set<string>()
    items = obj.items.map((raw) => {
      const item = asRecord(raw, 'Invalid delivery item')
      rejectUnknownKeys(item, ['artifactId', 'versionId'], 'Invalid delivery item')
      const artifactId = assertUuid(item.artifactId, 'artifactId')
      const versionId = item.versionId !== undefined ? assertUuid(item.versionId, 'versionId') : undefined
      const key = `${artifactId}:${versionId ?? 'current'}`
      if (seen.has(key)) throw new BadRequestException('Duplicate delivery item')
      seen.add(key)
      return { artifactId, versionId }
    })
  }

  if (scopeType === 'single') {
    if (!items || items.length !== 1) throw new BadRequestException('Single delivery requires exactly 1 item')
  } else if (scopeType === 'selection') {
    if (!items || items.length < 1) throw new BadRequestException('Selection delivery requires at least 1 item')
  } else if (scopeType === 'project') {
    if (!projectTag) throw new BadRequestException('Project delivery requires projectTag')
    if (items !== undefined && items.length < 1) {
      throw new BadRequestException('Delivery items cannot be empty')
    }
  }

  return { title, note, scopeType, projectTag, items }
}

import { createHmac, timingSafeEqual } from 'node:crypto'
import { BadRequestException, UnauthorizedException } from '@nestjs/common'
import type { LibraryArtifactKind } from '@template/contracts'

export const MAX_SINGLE_FILE_BYTES = 100 * 1024 * 1024 // 100 MiB
export const MAX_BUNDLE_TOTAL_BYTES = 50 * 1024 * 1024 // 50 MiB
export const MAX_BUNDLE_FILE_COUNT = 200
export const MAX_EXCEL_SHEETS = 50
export const MAX_EXCEL_ROWS_PER_SHEET = 500
export const MAX_EXCEL_COLS_PER_SHEET = 50
export const DEFAULT_UPLOAD_TTL_MS = 30 * 60 * 1000 // 30 minutes
export const DEFAULT_PREVIEW_TOKEN_TTL_SECONDS = 15 * 60 // 15 minutes

export const HTML_SANDBOX_CSP =
  "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
  "img-src 'self' data: blob:; " +
  "style-src 'self' 'unsafe-inline' data: blob:; " +
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; " +
  "font-src 'self' data: blob:; " +
  "connect-src 'none'; " +
  "form-action 'self'; " +
  "frame-src 'none'; " +
  "object-src 'none'; " +
  "base-uri 'self'"

export function buildLibrarySandboxCsp(previewToken: string, publicApiBase?: string): string {
  if (!publicApiBase || !/^[a-z0-9_-]+\.[a-z0-9_-]+$/i.test(previewToken)) return HTML_SANDBOX_CSP

  let base: URL
  try {
    base = new URL(publicApiBase)
  } catch {
    return HTML_SANDBOX_CSP
  }
  if (!/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i.test(base.origin) ||
    base.username || base.password || base.search || base.hash ||
    !/^\/[a-z0-9/_.-]*$/i.test(base.pathname)) return HTML_SANDBOX_CSP

  // WebView treats the sandboxed document as opaque, so its bundle cannot rely on 'self'.
  const scope = `${base.origin}${base.pathname.replace(/\/$/, '')}/task-sprite/library/preview-sandbox/${previewToken}/bundle/`
  return [
    "sandbox allow-scripts allow-forms allow-modals",
    "default-src 'none'",
    `img-src ${scope} data: blob:`,
    `style-src ${scope} 'unsafe-inline' data: blob:`,
    `script-src ${scope} 'unsafe-inline' 'unsafe-eval' blob:`,
    `font-src ${scope} data: blob:`,
    `media-src ${scope} data: blob:`,
    "connect-src 'none'",
    `form-action ${scope}`,
    `frame-src ${scope}`,
    "object-src 'none'",
    "base-uri 'none'"
  ].join('; ')
}

export const SVG_SANDBOX_CSP = "sandbox; default-src 'none'"

const EXTENSION_TO_MIME: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip'
}

const EXTENSION_TO_KIND: Record<string, LibraryArtifactKind> = {
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.html': 'html',
  '.htm': 'html'
}

const MIME_TO_KIND: Record<string, LibraryArtifactKind> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/pdf': 'pdf',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'image/svg+xml': 'image',
  'text/markdown': 'markdown',
  'text/html': 'html'
}

export function extractExtension(fileName: string): string {
  const base = fileName.trim().split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot).toLowerCase()
}

export function guessMimeType(filePath: string, fallback = 'application/octet-stream'): string {
  const ext = extractExtension(filePath)
  return (ext && EXTENSION_TO_MIME[ext]) || fallback
}

export function classifyArtifactKind(
  fileName: string,
  mimeType?: string,
  explicitKind?: LibraryArtifactKind,
  uploadMode?: 'single' | 'html_zip' | 'html_files'
): { kind: LibraryArtifactKind; mimeType: string } {
  if (uploadMode === 'html_zip' || uploadMode === 'html_files') {
    const defaultMime = uploadMode === 'html_zip' ? 'application/zip' : 'text/html; charset=utf-8'
    return { kind: 'html', mimeType: normalizeMimeType(mimeType) || guessMimeType(fileName, defaultMime) }
  }
  const normalizedMime = normalizeMimeType(mimeType)
  const baseMime = normalizedMime ? normalizedMime.split(';')[0].trim().toLowerCase() : ''
  const ext = extractExtension(fileName)
  const inferredKind =
    explicitKind ??
    (ext ? EXTENSION_TO_KIND[ext] : undefined) ??
    (baseMime ? MIME_TO_KIND[baseMime] : undefined) ??
    'other'
  const resolvedMime = normalizedMime || guessMimeType(fileName, 'application/octet-stream')
  return { kind: inferredKind, mimeType: resolvedMime }
}

export function normalizeMimeType(mimeType?: string): string | null {
  if (typeof mimeType !== 'string') return null
  const trimmed = mimeType.trim()
  if (!trimmed || trimmed.length > 160 || /[\r\n\0]/.test(trimmed)) return null
  return trimmed
}

export function sanitizeFileName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 200 || /[\0\r\n/\\]/.test(trimmed)) {
    throw new BadRequestException('Invalid file name')
  }
  if (trimmed === '.' || trimmed === '..') {
    throw new BadRequestException('Invalid file name')
  }
  return trimmed
}

export function storageSafeFileName(fileName: string): string {
  const ext = extractExtension(fileName).replace(/[^a-z0-9.]/g, '').slice(0, 16)
  const base = fileName
    .slice(0, ext ? fileName.length - ext.length : fileName.length)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return `${base || 'file'}${ext}`
}

/**
 * Strictly validates and normalizes a relative path inside an HTML bundle.
 * Blocks path traversal (`..`, `.`), leading slashes, backslashes, drive letters,
 * control characters, and encoded traversal sequences.
 */
export function normalizeBundleRelativePath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new BadRequestException('Invalid bundle asset path')
  }
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > 512) {
    throw new BadRequestException('Invalid bundle asset path')
  }
  if (/[\0\r\n\\]/.test(trimmed) || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new BadRequestException('Invalid bundle asset path')
  }
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new BadRequestException('Absolute paths are not allowed in bundle')
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    throw new BadRequestException('Malformed URI encoding in bundle asset path')
  }
  if (/[\0\r\n\\]/.test(decoded) || /[\x00-\x1f\x7f]/.test(decoded) || decoded.startsWith('/') || /^[a-zA-Z]:/.test(decoded)) {
    throw new BadRequestException('Invalid bundle asset path')
  }
  const check = (value: string): string[] => {
    const parts = value.split('/')
    if (parts.length === 0 || parts.length > 32) {
      throw new BadRequestException('Invalid bundle asset path')
    }
    for (const part of parts) {
      if (!part || part === '.' || part === '..') {
        throw new BadRequestException('Path traversal is not allowed in bundle')
      }
    }
    return parts
  }
  check(trimmed)
  const parts = check(decoded)
  return parts.join('/')
}

export function buildContentDisposition(disposition: 'attachment' | 'inline', fileName: string): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download'
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
}

export interface PreviewTokenPayload {
  v: 1
  versionId: string
  accountId: string
  exp: number
}

function previewSigningSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.TASK_SPRITE_LIBRARY_PREVIEW_SECRET || env.JWT_SECRET
  if (!secret || secret.length < 16) {
    throw new Error('TASK_SPRITE_LIBRARY_PREVIEW_SECRET or JWT_SECRET is required for preview tokens')
  }
  return secret
}

export function signPreviewToken(
  input: { versionId: string; accountId: string; ttlSeconds?: number },
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now()
): { token: string; expiresAt: string } {
  const ttl = input.ttlSeconds ?? DEFAULT_PREVIEW_TOKEN_TTL_SECONDS
  const exp = Math.floor(nowMs / 1000) + ttl
  const payload: PreviewTokenPayload = {
    v: 1,
    versionId: input.versionId,
    accountId: input.accountId,
    exp
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', previewSigningSecret(env))
    .update(`task-sprite-library-preview-v1:${encoded}`)
    .digest('base64url')
  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString()
  }
}

export function verifyPreviewToken(
  token: string,
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now()
): PreviewTokenPayload {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw new UnauthorizedException('Invalid preview token')
  }
  const [encoded, sig] = token.split('.')
  const expected = createHmac('sha256', previewSigningSecret(env))
    .update(`task-sprite-library-preview-v1:${encoded}`)
    .digest('base64url')
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new UnauthorizedException('Invalid preview token')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  } catch {
    throw new UnauthorizedException('Invalid preview token')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new UnauthorizedException('Invalid preview token')
  }
  const payload = parsed as Partial<PreviewTokenPayload>
  if (
    payload.v !== 1 ||
    typeof payload.versionId !== 'string' ||
    typeof payload.accountId !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    throw new UnauthorizedException('Invalid preview token')
  }
  if (payload.exp <= Math.floor(nowMs / 1000)) {
    throw new UnauthorizedException('Preview token expired')
  }
  return payload as PreviewTokenPayload
}

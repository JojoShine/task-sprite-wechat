import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { join } from 'node:path'
import tls from 'node:tls'
import { parse as parseDotenv } from 'dotenv'
import type { SpriteReportPeriodType } from '@template/contracts'

export const TASK_SPRITE_MAIL_TRANSPORT = Symbol('TASK_SPRITE_MAIL_TRANSPORT')

export type ReportMailTransportKind = 'mock' | 'http' | 'smtp'

export interface ReportMailMessage {
  to: string
  from?: string
  replyTo?: string
  subject: string
  html: string
  text: string
  metadata?: {
    accountId: string
    periodType: SpriteReportPeriodType
    periodKey: string
  }
}

export interface ReportMailResult {
  messageId: string
  transport: ReportMailTransportKind
  serverResponse?: string
  mockFilePath?: string
}

export interface ReportMailTransport {
  readonly kind: ReportMailTransportKind
  send(message: ReportMailMessage): Promise<ReportMailResult>
}

export interface RecordedMockMail extends ReportMailMessage {
  from: string
  messageId: string
  sentAt: string
  mockFilePath?: string
}

export interface SmtpVerifyResult {
  ok: true
  host: string
  port: number
  secure: boolean
  tlsActive: boolean
  greeting: string
  capabilities: string[]
  authMethod: 'PLAIN' | 'LOGIN' | 'NONE'
  envelopeFrom: string
}

export interface RedactedReportMailConfigSummary {
  transport: ReportMailTransportKind
  from: string
  replyTo: string | null
  publicUrl: string
  envFileLoaded: string | null
  host?: string
  port?: number
  secure?: boolean
  user?: string | null
  passConfigured?: boolean
  httpUrl?: string
  apiKeyConfigured?: boolean
  mockDir?: string | null
}

const DEFAULT_FROM = 'Task Sprite <noreply@tbtparent.me>'
const DEFAULT_DOMAIN = 'tbtparent.me'

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function encodeHeaderUtf8(value: string): string {
  const clean = sanitizeHeaderValue(value)
  if (/^[\x20-\x7E]*$/.test(clean)) return clean
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`
}

export function extractEmailAddress(headerValue: string): string {
  const clean = sanitizeHeaderValue(headerValue)
  const angle = clean.match(/<([^<>\s]+@[^<>\s]+)>/)
  return angle ? angle[1] : clean
}

function formatFromHeader(from: string): string {
  const clean = sanitizeHeaderValue(from)
  const angle = clean.match(/^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/)
  if (!angle) return clean
  const display = angle[1].replace(/^"|"$/g, '').trim()
  return `${encodeHeaderUtf8(display)} <${angle[2]}>`
}

function wrapBase64(content: string): string {
  const b64 = Buffer.from(content, 'utf8').toString('base64')
  return b64.match(/.{1,76}/g)?.join('\r\n') ?? ''
}

export function buildMimeMessage(message: ReportMailMessage & { from: string; messageId: string }): string {
  const boundary = `ts_alt_${randomBytes(12).toString('hex')}`
  const headers = [
    `From: ${formatFromHeader(message.from)}`,
    `To: ${sanitizeHeaderValue(message.to)}`,
    ...(message.replyTo ? [`Reply-To: ${sanitizeHeaderValue(message.replyTo)}`] : []),
    `Subject: ${encodeHeaderUtf8(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${message.messageId}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  ]

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(message.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(message.html),
    `--${boundary}--`,
    ''
  ]

  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`
}

/**
 * Merges optional external mail env file (pointed to by TASK_SPRITE_MAIL_ENV_FILE)
 * with explicit environment variables. Explicit process env vars always take precedence,
 * and missing files are safely ignored so default dev/test flows are unaffected.
 */
export function resolveReportMailEnv(env: NodeJS.ProcessEnv = process.env): {
  merged: NodeJS.ProcessEnv
  envFileLoaded: string | null
} {
  const filePath = env.TASK_SPRITE_MAIL_ENV_FILE?.trim()
  if (!filePath || !existsSync(filePath)) {
    return { merged: env, envFileLoaded: null }
  }
  const parsed = parseDotenv(readFileSync(filePath, 'utf8'))
  const merged: NodeJS.ProcessEnv = { ...env }
  for (const [key, value] of Object.entries(parsed)) {
    if (!key.startsWith('TASK_SPRITE_MAIL_') && key !== 'TASK_SPRITE_PUBLIC_URL') continue
    if (merged[key] === undefined || merged[key] === '') {
      merged[key] = value
    }
  }
  return { merged, envFileLoaded: filePath }
}

export class MockReportMailTransport implements ReportMailTransport {
  readonly kind = 'mock' as const
  readonly sent: RecordedMockMail[] = []

  constructor(
    private readonly options: { from?: string; replyTo?: string; outputDir?: string } = {}
  ) {}

  async send(message: ReportMailMessage): Promise<ReportMailResult> {
    const messageId = `mock-${randomUUID()}@${DEFAULT_DOMAIN}`
    const from = message.from || this.options.from || DEFAULT_FROM
    const replyTo = message.replyTo || this.options.replyTo
    const sentAt = new Date().toISOString()
    let mockFilePath: string | undefined

    if (this.options.outputDir) {
      await mkdir(this.options.outputDir, { recursive: true })
      const safeKey = (message.metadata
        ? `${message.metadata.periodType}-${message.metadata.periodKey}-${message.metadata.accountId.slice(0, 8)}`
        : messageId
      ).replace(/[^a-zA-Z0-9._-]/g, '_')
      const stem = join(this.options.outputDir, `${Date.now()}-${safeKey}`)
      mockFilePath = `${stem}.html`
      await writeFile(mockFilePath, message.html, 'utf8')
      await writeFile(`${stem}.txt`, message.text, 'utf8')
      await writeFile(`${stem}.json`, JSON.stringify({ messageId, sentAt, from, to: message.to, replyTo, subject: message.subject, metadata: message.metadata }, null, 2), 'utf8')
    }

    this.sent.push({
      ...message,
      from,
      ...(replyTo ? { replyTo } : {}),
      messageId,
      sentAt,
      ...(mockFilePath ? { mockFilePath } : {})
    })

    return { messageId, transport: 'mock', ...(mockFilePath ? { mockFilePath } : {}) }
  }
}

export interface HttpReportMailOptions {
  url: string
  apiKey: string
  from: string
  replyTo?: string
  timeoutMs?: number
  fetcher?: typeof fetch
}

/**
 * Standard HTTPS JSON Mail API transport (compatible with Resend `POST /emails`
 * and self-hosted HTTPS mail relays accepting `{ from, to, subject, html, text }`).
 */
export class HttpReportMailTransport implements ReportMailTransport {
  readonly kind = 'http' as const
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly options: HttpReportMailOptions) {
    this.fetcher = options.fetcher ?? fetch
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  async send(message: ReportMailMessage): Promise<ReportMailResult> {
    const from = message.from || this.options.from
    const replyTo = message.replyTo || this.options.replyTo
    const response = await this.fetcher(this.options.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.options.apiKey}`
      },
      body: JSON.stringify({
        from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(replyTo ? { reply_to: replyTo } : {})
      }),
      signal: AbortSignal.timeout(this.timeoutMs)
    })

    const bodyText = await response.text().catch(() => '')
    if (!response.ok) {
      throw new Error(`HTTP mail API failed (${response.status}): ${bodyText.slice(0, 300)}`)
    }

    let messageId = `http-${randomUUID()}`
    try {
      const parsed = JSON.parse(bodyText) as { id?: unknown; messageId?: unknown }
      if (typeof parsed.id === 'string' && parsed.id) messageId = parsed.id
      else if (typeof parsed.messageId === 'string' && parsed.messageId) messageId = parsed.messageId
    } catch {
      // Non-JSON 2xx response still counts as accepted.
    }

    return { messageId, transport: 'http' }
  }
}

export interface SmtpReportMailOptions {
  host: string
  port: number
  secure: boolean
  user?: string
  pass?: string
  from: string
  replyTo?: string
  heloDomain?: string
  timeoutMs?: number
  /** Allow plain TCP without STARTTLS (for local SMTP test harnesses only). */
  allowInsecurePlaintext?: boolean
}

interface SmtpResponse {
  code: number
  lines: string[]
}

class SmtpLineReader {
  private buffer = ''
  private queue: SmtpResponse[] = []
  private pendingLines: string[] = []
  private waiter: { resolve: (res: SmtpResponse) => void; reject: (err: Error) => void } | null = null
  private closedError: Error | null = null

  attach(socket: net.Socket): void {
    socket.on('data', chunk => this.onData(chunk.toString('utf8')))
    socket.on('error', err => this.fail(err instanceof Error ? err : new Error(String(err))))
    socket.on('close', () => this.fail(new Error('SMTP connection closed unexpectedly')))
  }

  private onData(text: string): void {
    this.buffer += text
    let newlineIndex = this.buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, '')
      this.buffer = this.buffer.slice(newlineIndex + 1)
      this.pendingLines.push(line)
      const match = line.match(/^(\d{3})([ -])/)
      if (match && match[2] === ' ') {
        const response: SmtpResponse = { code: Number(match[1]), lines: this.pendingLines }
        this.pendingLines = []
        if (this.waiter) {
          const waiter = this.waiter
          this.waiter = null
          waiter.resolve(response)
        } else {
          this.queue.push(response)
        }
      }
      newlineIndex = this.buffer.indexOf('\n')
    }
  }

  private fail(err: Error): void {
    if (this.closedError) return
    this.closedError = err
    if (this.waiter) {
      const waiter = this.waiter
      this.waiter = null
      waiter.reject(err)
    }
  }

  read(): Promise<SmtpResponse> {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift()!)
    if (this.closedError) return Promise.reject(this.closedError)
    return new Promise<SmtpResponse>((resolve, reject) => {
      this.waiter = { resolve, reject }
    })
  }
}

interface ActiveSmtpSession {
  socket: net.Socket
  command: (line: string, expectedCodes: number[]) => Promise<SmtpResponse>
  greeting: string
  capabilities: string[]
  tlsActive: boolean
  authMethod: 'PLAIN' | 'LOGIN' | 'NONE'
  domain: string
  fromAddr: string
  close: () => void
}

/**
 * Native Node net/tls SMTP transport supporting SMTPS (port 465), STARTTLS (port 587),
 * AUTH PLAIN / AUTH LOGIN, non-sending connection verification, and UTF-8 multipart/alternative MIME.
 */
export class SmtpReportMailTransport implements ReportMailTransport {
  readonly kind = 'smtp' as const

  constructor(private readonly options: SmtpReportMailOptions) {}

  private async openAndAuthenticate(fromHeader?: string): Promise<ActiveSmtpSession> {
    const from = fromHeader || this.options.from
    const fromAddr = extractEmailAddress(from)
    const domain = this.options.heloDomain || DEFAULT_DOMAIN
    const timeoutMs = this.options.timeoutMs ?? 15_000

    let socket: net.Socket = this.options.secure
      ? tls.connect({ host: this.options.host, port: this.options.port, servername: this.options.host })
      : net.connect({ host: this.options.host, port: this.options.port })

    let reader = new SmtpLineReader()
    reader.attach(socket)
    let tlsActive = this.options.secure

    const timer = setTimeout(() => {
      socket.destroy(new Error('SMTP request timed out'))
    }, timeoutMs)

    const close = () => {
      clearTimeout(timer)
      socket.end()
      socket.destroy()
    }

    const command = async (line: string, expectedCodes: number[]): Promise<SmtpResponse> => {
      socket.write(`${line}\r\n`)
      const response = await reader.read()
      if (!expectedCodes.includes(response.code)) {
        throw new Error(`SMTP error ${response.code}: ${response.lines.join(' | ')}`)
      }
      return response
    }

    try {
      const greeting = await reader.read()
      if (greeting.code !== 220) throw new Error(`SMTP greeting failed (${greeting.code})`)

      let ehlo = await command(`EHLO ${domain}`, [250])

      if (!this.options.secure) {
        const supportsStartTls = ehlo.lines.some(line => /\bSTARTTLS\b/i.test(line))
        if (supportsStartTls) {
          await command('STARTTLS', [220])
          socket.removeAllListeners('data')
          socket.removeAllListeners('error')
          socket.removeAllListeners('close')
          socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
            const upgraded: tls.TLSSocket = tls.connect({ socket, servername: this.options.host }, () => resolve(upgraded))
            upgraded.once('error', reject)
          })
          tlsActive = true
          reader = new SmtpLineReader()
          reader.attach(socket)
          ehlo = await command(`EHLO ${domain}`, [250])
        } else if (!this.options.allowInsecurePlaintext) {
          throw new Error('SMTP server does not support STARTTLS')
        }
      }

      let authMethod: 'PLAIN' | 'LOGIN' | 'NONE' = 'NONE'
      if (this.options.user) {
        const pass = this.options.pass ?? ''
        const authLine = ehlo.lines.find(line => /AUTH[\s=]/i.test(line)) ?? ''
        const supportsLogin = /\bLOGIN\b/i.test(authLine)
        const supportsPlain = /\bPLAIN\b/i.test(authLine)
        if (supportsPlain && !supportsLogin) {
          const token = Buffer.from(`\0${this.options.user}\0${pass}`, 'utf8').toString('base64')
          await command(`AUTH PLAIN ${token}`, [235])
          authMethod = 'PLAIN'
        } else if (supportsLogin || !supportsPlain) {
          await command('AUTH LOGIN', [334])
          await command(Buffer.from(this.options.user, 'utf8').toString('base64'), [334])
          await command(Buffer.from(pass, 'utf8').toString('base64'), [235])
          authMethod = 'LOGIN'
        } else {
          const token = Buffer.from(`\0${this.options.user}\0${pass}`, 'utf8').toString('base64')
          await command(`AUTH PLAIN ${token}`, [235])
          authMethod = 'PLAIN'
        }
      }

      const capabilities = ehlo.lines
        .slice(1)
        .map(line => line.replace(/^250[ -]/, '').trim())
        .filter(Boolean)

      return {
        socket,
        command,
        greeting: greeting.lines[0] ?? '220',
        capabilities,
        tlsActive,
        authMethod,
        domain,
        fromAddr,
        close
      }
    } catch (error) {
      close()
      throw error
    }
  }

  /**
   * Verifies TLS connection, EHLO handshake, and SMTP authentication (235),
   * then immediately sends QUIT without sending MAIL FROM / RCPT TO / DATA.
   */
  async verifyConnection(): Promise<SmtpVerifyResult> {
    const session = await this.openAndAuthenticate()
    try {
      await session.command('QUIT', [221]).catch(() => undefined)
      return {
        ok: true,
        host: this.options.host,
        port: this.options.port,
        secure: this.options.secure,
        tlsActive: session.tlsActive,
        greeting: session.greeting,
        capabilities: session.capabilities,
        authMethod: session.authMethod,
        envelopeFrom: session.fromAddr
      }
    } finally {
      session.close()
    }
  }

  async send(message: ReportMailMessage): Promise<ReportMailResult> {
    const from = message.from || this.options.from
    const replyTo = message.replyTo || this.options.replyTo
    const toAddr = extractEmailAddress(message.to)
    const session = await this.openAndAuthenticate(from)
    const messageId = `${randomUUID()}@${session.domain}`
    const mime = buildMimeMessage({ ...message, from, ...(replyTo ? { replyTo } : {}), messageId })

    try {
      await session.command(`MAIL FROM:<${session.fromAddr}>`, [250])
      await session.command(`RCPT TO:<${toAddr}>`, [250, 251])
      await session.command('DATA', [354])
      // Base64 parts never begin with '.', but dot-stuff defensively per RFC 5321.
      const stuffed = mime.replace(/(^|\r\n)\./g, '$1..')
      const dataAck = await session.command(`${stuffed}\r\n.`, [250])
      await session.command('QUIT', [221]).catch(() => undefined)

      return { messageId, transport: 'smtp', serverResponse: dataAck.lines.join(' | ') }
    } finally {
      session.close()
    }
  }
}

export function describeReportMailConfig(env: NodeJS.ProcessEnv = process.env): RedactedReportMailConfigSummary {
  const { merged, envFileLoaded } = resolveReportMailEnv(env)
  const mode = (merged.TASK_SPRITE_MAIL_TRANSPORT || 'mock').trim().toLowerCase()
  const transport: ReportMailTransportKind = mode === 'http' || mode === 'smtp' ? mode : 'mock'
  const from = merged.TASK_SPRITE_MAIL_FROM?.trim() || DEFAULT_FROM
  const replyTo = merged.TASK_SPRITE_MAIL_REPLY_TO?.trim() || null
  const publicUrl = merged.TASK_SPRITE_PUBLIC_URL?.trim() || `https://${DEFAULT_DOMAIN}`

  if (transport === 'smtp') {
    const secure = merged.TASK_SPRITE_MAIL_SMTP_SECURE !== 'false'
    return {
      transport,
      from,
      replyTo,
      publicUrl,
      envFileLoaded,
      host: merged.TASK_SPRITE_MAIL_SMTP_HOST?.trim() || '',
      port: Number(merged.TASK_SPRITE_MAIL_SMTP_PORT || (secure ? 465 : 587)),
      secure,
      user: merged.TASK_SPRITE_MAIL_SMTP_USER?.trim() || null,
      passConfigured: Boolean(merged.TASK_SPRITE_MAIL_SMTP_PASS)
    }
  }

  if (transport === 'http') {
    return {
      transport,
      from,
      replyTo,
      publicUrl,
      envFileLoaded,
      httpUrl: merged.TASK_SPRITE_MAIL_HTTP_URL?.trim() || '',
      apiKeyConfigured: Boolean(merged.TASK_SPRITE_MAIL_HTTP_API_KEY?.trim())
    }
  }

  return {
    transport: 'mock',
    from,
    replyTo,
    publicUrl,
    envFileLoaded,
    mockDir: merged.TASK_SPRITE_MAIL_MOCK_DIR?.trim() || null
  }
}

export function createReportMailTransportFromEnv(env: NodeJS.ProcessEnv = process.env): ReportMailTransport {
  const { merged } = resolveReportMailEnv(env)
  const mode = (merged.TASK_SPRITE_MAIL_TRANSPORT || 'mock').trim().toLowerCase()
  const from = merged.TASK_SPRITE_MAIL_FROM?.trim() || ''
  const replyTo = merged.TASK_SPRITE_MAIL_REPLY_TO?.trim() || undefined

  if (mode === 'mock') {
    return new MockReportMailTransport({
      from: from || DEFAULT_FROM,
      replyTo,
      outputDir: merged.TASK_SPRITE_MAIL_MOCK_DIR?.trim() || undefined
    })
  }

  if (mode === 'http') {
    const url = merged.TASK_SPRITE_MAIL_HTTP_URL?.trim() || ''
    const apiKey = merged.TASK_SPRITE_MAIL_HTTP_API_KEY?.trim() || ''
    if (!url || !apiKey || !from) {
      throw new Error('HTTP mail transport requires TASK_SPRITE_MAIL_HTTP_URL, TASK_SPRITE_MAIL_HTTP_API_KEY, and TASK_SPRITE_MAIL_FROM')
    }
    return new HttpReportMailTransport({ url, apiKey, from, replyTo })
  }

  if (mode === 'smtp') {
    const host = merged.TASK_SPRITE_MAIL_SMTP_HOST?.trim() || ''
    const secure = merged.TASK_SPRITE_MAIL_SMTP_SECURE !== 'false'
    const port = Number(merged.TASK_SPRITE_MAIL_SMTP_PORT || (secure ? 465 : 587))
    const user = merged.TASK_SPRITE_MAIL_SMTP_USER?.trim() || undefined
    const pass = merged.TASK_SPRITE_MAIL_SMTP_PASS || undefined
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !from) {
      throw new Error('SMTP mail transport requires valid TASK_SPRITE_MAIL_SMTP_HOST, TASK_SPRITE_MAIL_SMTP_PORT, and TASK_SPRITE_MAIL_FROM')
    }
    return new SmtpReportMailTransport({ host, port, secure, user, pass, from, replyTo })
  }

  throw new Error(`Unsupported TASK_SPRITE_MAIL_TRANSPORT: ${mode}`)
}

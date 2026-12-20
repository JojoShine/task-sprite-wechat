import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common'
import { adminSm2 } from './license-admin-sm2.js'

const SESSION_COOKIE = 'task_sprite_admin'
const CHALLENGE_COOKIE = 'task_sprite_admin_sm2'
const HOURS = 8
const CHALLENGE_SECONDS = 90
const MAX_PENDING_CHALLENGES = 256
const TOKEN = /^[A-Za-z0-9_-]{43}$/

type LoginChallenge = {
  binding: string
  privateKey: string
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}

function cookieValue(name: string, cookie?: string): string {
  const prefix = name + '='
  return cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith(prefix))?.slice(prefix.length) ?? ''
}

function adminCookie(name: string, value: string, lifetime: number): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  return `${name}=${value}; Path=/task-sprite/; HttpOnly; SameSite=Strict; Max-Age=${value ? lifetime : 0}${secure}`
}

function loginRejected(): UnauthorizedException {
  return new UnauthorizedException('登录验证失败，请重新输入密码')
}

export function hashAdminPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + scryptSync(password, salt, 32).toString('hex')
}

@Injectable()
export class LicenseAdminAuth {
  // Keys live only for the challenge lifetime and are never persisted to disk or the database.
  private readonly pending = new Map<string, LoginChallenge>()

  private config() {
    const hash = process.env.TASK_SPRITE_ADMIN_PASSWORD_HASH || ''
    const secret = process.env.TASK_SPRITE_ADMIN_SESSION_SECRET || ''
    const origin = process.env.TASK_SPRITE_ADMIN_ORIGIN || ''
    if (secret.length < 32 || !/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(hash) || !URL.canParse(origin)) {
      throw new ServiceUnavailableException('管理员后台尚未配置')
    }
    const url = new URL(origin)
    const localHttp = url.protocol === 'http:' && url.hostname === 'localhost' && process.env.NODE_ENV !== 'production'
    if (url.origin !== origin || (url.protocol !== 'https:' && !localHttp)) {
      throw new ServiceUnavailableException('管理员后台需要有效的 HTTPS 来源')
    }
    const key = createHmac('sha256', secret).update('task-sprite-admin:sm2:v1:' + origin + ':' + hash).digest()
    return { hash, origin, key }
  }

  checkOrigin(origin?: string): void {
    if (origin !== this.config().origin) throw new ForbiddenException('请从管理员后台操作')
  }

  createChallenge() {
    if (this.pending.size >= MAX_PENDING_CHALLENGES) {
      throw new ServiceUnavailableException('登录请求较多，请稍后重试')
    }
    const challenge = randomBytes(32).toString('base64url')
    const binding = randomBytes(32).toString('base64url')
    const { publicKey, privateKey } = adminSm2.generateKeyPairHex()
    const expiresAt = Date.now() + CHALLENGE_SECONDS * 1000
    const timer = setTimeout(() => this.pending.delete(challenge), CHALLENGE_SECONDS * 1000)
    timer.unref()
    this.pending.set(challenge, { binding, privateKey, expiresAt, timer })
    return { challenge, publicKey, binding }
  }

  login(body: unknown, cookie?: string): string {
    const { hash, key } = this.config()
    if (!body || typeof body !== 'object' || !('challenge' in body) || !('ciphertext' in body) || 'password' in body ||
      typeof body.challenge !== 'string' || !TOKEN.test(body.challenge)) throw loginRejected()

    const binding = cookieValue(CHALLENGE_COOKIE, cookie)
    const issued = this.pending.get(body.challenge)
    if (!issued || issued.expiresAt <= Date.now() || !TOKEN.test(binding) ||
      !timingSafeEqual(Buffer.from(binding), Buffer.from(issued.binding))) throw loginRejected()

    // Consume before validating the ciphertext or password so every issued challenge only gets one attempt.
    this.pending.delete(body.challenge)
    clearTimeout(issued.timer)
    if (typeof body.ciphertext !== 'string' || body.ciphertext.length > 4096 ||
      !/^(?:[a-f0-9]{2}){97,}$/i.test(body.ciphertext)) throw loginRejected()

    let decoded: { challenge?: unknown; password?: unknown } | null
    try {
      decoded = JSON.parse(adminSm2.doDecrypt(body.ciphertext, issued.privateKey, 1))
    } catch {
      throw loginRejected()
    }
    if (decoded?.challenge !== body.challenge || typeof decoded.password !== 'string' ||
      !decoded.password.length || decoded.password.length > 256) throw loginRejected()

    const [salt, expected] = hash.split(':')
    const actual = scryptSync(decoded.password, salt, 32)
    if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) throw loginRejected()
    const payload = `${Date.now() + HOURS * 3600000}.${randomBytes(24).toString('hex')}`
    return payload + '.' + createHmac('sha256', key).update(payload).digest('hex')
  }

  authenticated(cookie?: string): boolean {
    try {
      const value = cookieValue(SESSION_COOKIE, cookie)
      if (!/^\d{13}\.[a-f0-9]{48}\.[a-f0-9]{64}$/.test(value)) return false
      const [expiry, nonce, signature] = value.split('.')
      const time = Number(expiry)
      const now = Date.now()
      if (time <= now || time > now + HOURS * 3600000) return false
      const expected = createHmac('sha256', this.config().key).update(`${expiry}.${nonce}`).digest()
      return timingSafeEqual(expected, Buffer.from(signature, 'hex'))
    } catch {
      return false
    }
  }

  require(cookie?: string): void {
    if (!this.authenticated(cookie)) throw new UnauthorizedException('请先登录管理员后台')
  }

  challengeCookie(value: string): string {
    return adminCookie(CHALLENGE_COOKIE, value, CHALLENGE_SECONDS)
  }

  cookie(value: string): string {
    return adminCookie(SESSION_COOKIE, value, HOURS * 3600)
  }
}

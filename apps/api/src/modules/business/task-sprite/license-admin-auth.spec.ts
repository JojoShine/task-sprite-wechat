import { createHmac } from 'node:crypto'
import { LicenseAdminAuth, hashAdminPassword } from './license-admin-auth.js'
import { adminSm2 } from './license-admin-sm2.js'

const password = 'test-admin-password'
const secret = 'test-session-secret-with-at-least-32-bytes'

beforeEach(() => {
  vi.stubEnv('TASK_SPRITE_ADMIN_PASSWORD_HASH', hashAdminPassword(password))
  vi.stubEnv('TASK_SPRITE_ADMIN_SESSION_SECRET', secret)
  vi.stubEnv('TASK_SPRITE_ADMIN_ORIGIN', 'https://example.test')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function encryptedLogin(auth: LicenseAdminAuth, input = password, innerChallenge?: string) {
  const issued = auth.createChallenge()
  const body = {
    challenge: issued.challenge,
    ciphertext: adminSm2.doEncrypt(JSON.stringify({ challenge: innerChallenge ?? issued.challenge, password: input }), issued.publicKey, 1),
  }
  return { body, cookie: auth.challengeCookie(issued.binding).split(';')[0] }
}

it('issues a fresh signed, expiring session after decrypting the correct password', () => {
  const auth = new LicenseAdminAuth()
  const { body, cookie } = encryptedLogin(auth)
  const session = auth.cookie(auth.login(body, cookie)).split(';')[0]

  expect(auth.authenticated(session)).toBe(true)
  expect(auth.authenticated(session + 'x')).toBe(false)
  expect(auth.authenticated()).toBe(false)
  vi.useFakeTimers()
  vi.setSystemTime(Date.now() + 9 * 3600000)
  expect(auth.authenticated(session)).toBe(false)
})

it('rejects challenge replay, wrong password and wrong encrypted challenge', () => {
  const auth = new LicenseAdminAuth()
  const first = encryptedLogin(auth)
  expect(auth.login(first.body, first.cookie)).toEqual(expect.any(String))
  expect(() => auth.login(first.body, first.cookie)).toThrow('登录验证失败')

  const wrong = encryptedLogin(auth, 'incorrect')
  expect(() => auth.login(wrong.body, wrong.cookie)).toThrow('登录验证失败')
  expect(() => auth.login(wrong.body, wrong.cookie)).toThrow('登录验证失败')

  const mismatched = encryptedLogin(auth, password, 'different-challenge')
  expect(() => auth.login(mismatched.body, mismatched.cookie)).toThrow('登录验证失败')
})

it('rejects ciphertext tampering and expired or unbound challenges', () => {
  vi.useFakeTimers()
  const auth = new LicenseAdminAuth()
  const first = encryptedLogin(auth)
  expect(() => auth.login(first.body)).toThrow('登录验证失败')
  const tail = first.body.ciphertext.at(-1)
  const corrupt = first.body.ciphertext.slice(0, -1) + (tail === '0' ? '1' : '0')
  expect(() => auth.login({ ...first.body, ciphertext: corrupt }, first.cookie)).toThrow('登录验证失败')
  expect(() => auth.login(first.body, first.cookie)).toThrow('登录验证失败')

  const expired = encryptedLogin(auth)
  vi.advanceTimersByTime(90_000)
  expect(() => auth.login(expired.body, expired.cookie)).toThrow('登录验证失败')
})

it('rejects sessions signed before the SM2 transition', () => {
  const auth = new LicenseAdminAuth()
  const legacyKey = createHmac('sha256', secret).update(process.env.TASK_SPRITE_ADMIN_PASSWORD_HASH!).digest()
  const payload = (Date.now() + 3600000) + '.' + 'a'.repeat(48)
  const signature = createHmac('sha256', legacyKey).update(payload).digest('hex')
  expect(auth.authenticated('task_sprite_admin=' + payload + '.' + signature)).toBe(false)
})

it('checks the exact HTTPS origin and allows localhost only for local testing', () => {
  const auth = new LicenseAdminAuth()
  expect(() => auth.checkOrigin()).toThrow('请从管理员后台操作')
  expect(() => auth.checkOrigin('https://hostile.test')).toThrow('请从管理员后台操作')
  expect(() => auth.checkOrigin('https://example.test')).not.toThrow()
  vi.stubEnv('TASK_SPRITE_ADMIN_ORIGIN', 'http://example.test')
  expect(() => auth.checkOrigin('http://example.test')).toThrow('HTTPS')
  vi.stubEnv('TASK_SPRITE_ADMIN_ORIGIN', 'http://localhost:3102')
  expect(() => auth.checkOrigin('http://localhost:3102')).not.toThrow()
  vi.stubEnv('NODE_ENV', 'production')
  expect(() => auth.checkOrigin('http://localhost:3102')).toThrow('HTTPS')
  vi.stubEnv('TASK_SPRITE_ADMIN_ORIGIN', 'https://example.test')
  expect(auth.challengeCookie('value')).toContain('; Secure')
  expect(auth.cookie('value')).toContain('; Secure')
  vi.stubEnv('TASK_SPRITE_ADMIN_PASSWORD_HASH', '')
  expect(() => auth.checkOrigin('https://example.test')).toThrow('尚未配置')
})

import { Script } from 'node:vm'
import { adminPage, adminScript } from './license-admin.page.js'
import { adminSm2Script } from './license-admin-sm2.js'

it('ships browser-parseable admin scripts', () => {
  expect(() => new Script(adminSm2Script)).not.toThrow()
  expect(() => new Script(adminScript)).not.toThrow()
})

it('renders password login and submits the encrypted challenge envelope', () => {
  const page = adminPage()
  expect(page).toContain('type="password"')
  expect(page).toContain('autocomplete="current-password"')
  expect(page).not.toContain('id="passkey-login"')
  expect(adminScript).toContain("request('/login/challenge',{})")
  expect(adminScript).toContain("request('/login',{challenge,ciphertext})")
})

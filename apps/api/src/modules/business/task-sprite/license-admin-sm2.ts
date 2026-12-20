import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const adminSm2 = (require('sm-crypto') as { sm2: {
  generateKeyPairHex(): { publicKey: string; privateKey: string }
  doEncrypt(value: string, publicKey: string, cipherMode: 1): string
  doDecrypt(ciphertext: string, privateKey: string, cipherMode: 1): string
} }).sm2

// Use the pinned package's browser build behind the admin page's script hashes.
export const adminSm2Script = readFileSync(require.resolve('sm-crypto/dist/sm2.js'), 'utf8').trim()

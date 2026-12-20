export type { SpriteLicenseStatus } from '@template/contracts'
export function normalizeLicenseCode(value: string): string {
  const compact = value.toUpperCase().replace(/[\s-]/g, '')
  if (!/^TS[A-Z0-9]{24}$/.test(compact)) throw new Error('请输入完整的 TS 授权码。')
  return 'TS-' + compact.slice(2).match(/.{4}/g)!.join('-')
}

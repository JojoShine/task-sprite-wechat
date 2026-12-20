import{createCipheriv,createDecipheriv,randomBytes,randomInt}from'node:crypto'
import{ServiceUnavailableException}from'@nestjs/common'
export function generateLicenseCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const groups = Array.from({ length: 6 }, () =>
    Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(''))
  return 'TS-' + groups.join('-')
}
function key(){const value=process.env.TASK_SPRITE_LICENSE_ENCRYPTION_KEY||'';if(!/^[a-f0-9]{64}$/i.test(value))throw new ServiceUnavailableException('授权码加密存储尚未配置');return Buffer.from(value,'hex')}
export function sealLicenseCode(code:string,id:string){const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),nonce);cipher.setAAD(Buffer.from(id));const encrypted=Buffer.concat([cipher.update(code,'utf8'),cipher.final()]);return [nonce,cipher.getAuthTag(),encrypted].map(x=>x.toString('base64url')).join('.')}
export function openLicenseCode(value:string,id:string){try{const [nonce,tag,encrypted]=value.split('.').map(x=>Buffer.from(x,'base64url'));const cipher=createDecipheriv('aes-256-gcm',key(),nonce);cipher.setAAD(Buffer.from(id));cipher.setAuthTag(tag);return Buffer.concat([cipher.update(encrypted),cipher.final()]).toString('utf8')}catch{throw new ServiceUnavailableException('授权码读取失败，请检查加密密钥')}}

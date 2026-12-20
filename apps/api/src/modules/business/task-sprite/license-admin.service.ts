import { deviceDisplayName } from './device-name.js'
import {generateLicenseCode,openLicenseCode,sealLicenseCode}from'./license-code.js'
import {randomUUID}from'node:crypto'
import {BadRequestException,Inject,Injectable,NotFoundException}from'@nestjs/common'
import {Prisma,type PrismaClient}from'../../../generated/prisma/client.js'
import {PRISMA}from'../../../common/database/prisma.provider.js'
import {hashToken}from'../../auth/session.service.js'
const DAY=86400000,uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function input(value:unknown,keys:string[]):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new BadRequestException('参数不正确');return value as Record<string,unknown>}
function integer(value:unknown,fallback:number,max:number){const n=value??fallback;if(typeof n!=='number'||!Number.isInteger(n)||n<1||n>max)throw new BadRequestException('数量或天数超出范围');return n}
@Injectable()
export class LicenseAdminService{
 constructor(@Inject(PRISMA)private readonly prisma:PrismaClient){}
 async generate(value:unknown){
  const data=input(value,['count','durationDays','deviceLimit','label']),count=integer(data.count,10,500),durationDays=integer(data.durationDays,365,3650),deviceLimit=integer(data.deviceLimit,3,20)
  if(data.label!==undefined&&(typeof data.label!=='string'||data.label.length>60))throw new BadRequestException('批次备注最多60字')
  const batchId=randomUUID(),batchLabel=typeof data.label==='string'?data.label.trim():''
  const licenses=Array.from({length:count},()=>{const code=generateLicenseCode();return {id:randomUUID(),accountId:randomUUID(),code,durationDays,deviceLimit}})
  await this.prisma.$transaction([
   this.prisma.taskSpriteAccount.createMany({data:licenses.map(l=>({userId:l.accountId}))}),
   this.prisma.taskSpriteLicense.createMany({data:licenses.map(({code,...l})=>({...l,codeCiphertext:sealLicenseCode(code,l.id),codeHash:hashToken(code.replace(/-/g,'')),codeHint:code.slice(-4),expiresAt:null,batchId,batchLabel}))})
  ])
  return {batchId,licenses}
 }
 async list(query:{search?:string;status?:string;page?:string}){
  if(Object.values(query).some(value=>value!==undefined&&typeof value!=='string'))throw new BadRequestException('查询条件不正确')
  const search=(query.search??'').trim(),page=Number(query.page??'1'),status=query.status??'all',now=new Date()
  if(search.length>80||!Number.isSafeInteger(page)||page<1||!['all','pending','active','expired','disabled'].includes(status))throw new BadRequestException('查询条件不正确')
  const where:Prisma.TaskSpriteLicenseWhereInput={}
  if(status==='disabled')where.revokedAt={not:null}
  if(status!=='all'&&status!=='disabled')where.revokedAt=null
  if(status==='pending')where.expiresAt=null
  if(status==='active')where.expiresAt={gt:now}
  if(status==='expired')where.expiresAt={lte:now}
  if(search){where.OR=[{codeHint:{contains:search,mode:'insensitive'}},{batchLabel:{contains:search,mode:'insensitive'}}];if(uuid.test(search))where.OR.push({batchId:search});if(/^TS(?:[\s-]*[A-HJ-NP-Z2-9]){24}$/i.test(search))where.OR.push({codeHash:hashToken(search.toUpperCase().replace(/[\s-]/g,''))})}
  const [rows,total]=await this.prisma.$transaction([
   this.prisma.taskSpriteLicense.findMany({where,orderBy:[{createdAt:'desc'},{id:'asc'}],take:50,skip:(page-1)*50,select:{id:true,accountId:true,codeHint:true,codeCiphertext:true,durationDays:true,deviceLimit:true,activatedAt:true,expiresAt:true,revokedAt:true,createdAt:true,batchId:true,batchLabel:true,_count:{select:{members:true}},devices:{select:{id:true,installationId:true,name:true,createdAt:true,expiresAt:true,revokedAt:true},orderBy:{createdAt:'desc'}}}}),
   this.prisma.taskSpriteLicense.count({where})
  ])
  return {total,page,licenses:rows.map(({_count,devices,codeCiphertext,...l})=>({...l,canCopy:!!codeCiphertext,status:l.revokedAt?'disabled':!l.expiresAt?'pending':l.expiresAt<=now?'expired':'active',devicesUsed:devices.filter(d=>!d.revokedAt&&d.expiresAt>now).length,wechatUsers:_count.members,devices:devices.map(({installationId,...d})=>({...d,name:deviceDisplayName(d.name,installationId ?? d.id),status:d.revokedAt?'已撤销':d.expiresAt<=now?'已过期':'已激活'}))}))}
 }
 private async lock<T>(id:string,work:(tx:Prisma.TransactionClient,l:NonNullable<Awaited<ReturnType<PrismaClient['taskSpriteLicense']['findUnique']>>>)=>Promise<T>){
  if(!uuid.test(id))throw new NotFoundException('未找到授权码')
  return this.prisma.$transaction(async tx=>{await tx.$queryRaw(Prisma.sql`SELECT id FROM task_sprite_licenses WHERE id=${id}::uuid FOR UPDATE`);const l=await tx.taskSpriteLicense.findUnique({where:{id}});if(!l)throw new NotFoundException('未找到授权码');return work(tx,l)})
 }
 async copy(id:string){
  if(!uuid.test(id))throw new NotFoundException('未找到授权码')
  const l=await this.prisma.taskSpriteLicense.findUnique({where:{id},select:{codeCiphertext:true,codeHash:true}})
  if(!l)throw new NotFoundException('未找到授权码')
  if(!l.codeCiphertext)throw new BadRequestException('旧码未保存原文，无法复制；原授权保持有效')
  const code=openLicenseCode(l.codeCiphertext,id)
  if(hashToken(code.replace(/-/g,''))!==l.codeHash)throw new BadRequestException('授权码校验失败')
  return {code}
 }
 async updateRemark(id:string,value:unknown){const data=input(value,['remark']);if(typeof data.remark!=='string'||[...data.remark].length>60)throw new BadRequestException('备注最多60字');return this.lock(id,async(tx)=>{await tx.taskSpriteLicense.update({where:{id},data:{batchLabel:(data.remark as string).trim()}});return {ok:true}})}
 async addDevices(id:string,value:unknown){const count=integer(input(value,['count']).count,1,100);return this.lock(id,async(tx,l)=>{if(l.deviceLimit+count>100)throw new BadRequestException('单码电脑上限不能超过100台');await tx.taskSpriteLicense.update({where:{id},data:{deviceLimit:l.deviceLimit+count}});return {ok:true}})}
 async setDisabled(id:string,value:unknown){const data=input(value,['disabled']);if(typeof data.disabled!=='boolean')throw new BadRequestException('请选择停用或启用');const disabled=data.disabled;return this.lock(id,async(tx,l)=>{await tx.taskSpriteLicense.update({where:{id},data:{revokedAt:disabled?(l.revokedAt??new Date()):null}});return {ok:true}})}
 async renew(id:string,value:unknown){const days=integer(input(value,['days']).days,365,3650);return this.lock(id,async(tx,l)=>{
  if(!l.expiresAt){if(l.durationDays+days>36500)throw new BadRequestException('累计有效期超出范围');await tx.taskSpriteLicense.update({where:{id},data:{durationDays:l.durationDays+days}})}
  else {const expiresAt=new Date(Math.max(Date.now(),l.expiresAt.getTime())+days*DAY);await tx.taskSpriteLicense.update({where:{id},data:{expiresAt}});await tx.taskSpriteDevice.updateMany({where:{licenseId:id,revokedAt:null,expiresAt:{gte:l.expiresAt}},data:{expiresAt}})}
  return {ok:true}
 })}
}

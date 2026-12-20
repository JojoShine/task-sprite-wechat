import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { PrismaPg } from '@prisma/adapter-pg'
import { SignJWT } from 'jose'
import { PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { AccessGuard } from '../../auth/access.guard.js'
import { hashToken } from '../../auth/session.service.js'
import { TaskDeviceService } from './task-device.service.js'
import { TaskReportShareController, parseShare } from './task-report-share.controller.js'

const draft = { title:'工作周报', content:'手动修改\n\n1. 保留换行', completed:3, seconds:null, days:7 }
it.each([{days:0},{days:'7'},{content:' '},{title:'\n'},{completed:-1},{seconds:0.5},{tasks:[]}])('rejects invalid share %j', patch => {
  expect(()=>parseShare({...draft,...patch})).toThrow()
})

describe.skipIf(!process.env.TEST_DATABASE_URL)('report shares', () => {
  it('isolates the snapshot, creator controls, expiry and anonymous reads', async () => {
    const db = new PrismaClient({adapter:new PrismaPg({connectionString:process.env.TEST_DATABASE_URL})})
    const accountId = randomUUID()
    const users = [randomUUID(),randomUUID()]
    vi.stubEnv('JWT_SECRET', randomUUID())
    @Module({
      controllers:[TaskReportShareController],
      providers:[AccessGuard, TaskDeviceService, {provide:PRISMA,useValue:db}]
    })
    class TestModule {}
    const app = await NestFactory.create(TestModule,{logger:false,abortOnError:false})
    try {
      await db.user.createMany({data:users.map(id=>({id,wechatOpenId:id}))})
      await db.taskSpriteAccount.create({data:{userId:accountId}})
      const license = await db.taskSpriteLicense.create({data:{accountId,codeHash:randomUUID(),codeHint:'1234',expiresAt:new Date(Date.now()+60000)}})
      await db.taskSpriteMembership.createMany({data:users.map(userId=>({userId,licenseId:license.id}))})
      const tokens = await Promise.all(users.map(id=>new SignJWT({token_use:'miniapp'}).setSubject(id)
        .setProtectedHeader({alg:'HS256'}).sign(new TextEncoder().encode(process.env.JWT_SECRET))))
      await app.listen(0,'127.0.0.1')
      const url = (await app.getUrl())+'/task-sprite/report-shares'
      const request = (method:string, path:string, user:number|null, body?:unknown, workspace=accountId) =>
        fetch(url+path,{method,headers:{'content-type':'application/json','x-task-sprite-account':workspace,
          ...(user===null?{}:{authorization:'Bearer '+tokens[user]})},body:JSON.stringify(body)})
      const read = (token:string)=>request('POST','/read',null,{token})
      expect((await request('POST','',null,draft)).status).toBe(401)
      expect((await request('POST','',0,draft,randomUUID())).status).toBe(403)
      expect((await request('GET','',null)).status).toBe(401)
      const {token} = await (await request('POST','',0,draft)).json()
      const row = await db.taskSpriteReportShare.findUniqueOrThrow({where:{tokenHash:hashToken(token)}})
      expect(row.expiresAt!.getTime()-row.createdAt.getTime()).toBeCloseTo(7*86400000,-4)
      const response = await read(token)
      expect(response.headers.get('cache-control')).toContain('no-store')
      expect(await response.json()).toEqual({title:draft.title,content:draft.content,completed:3,seconds:null,expiresAt:row.expiresAt!.toISOString()})
      expect(await (await request('GET','',1)).json()).toEqual([])
      expect(await (await request('GET','',0)).json()).toEqual([{id:row.id,title:draft.title,createdAt:row.createdAt.toISOString(),expiresAt:row.expiresAt!.toISOString()}])
      expect((await request('DELETE','/'+row.id,1)).status).toBe(404)
      expect((await read(row.id)).status).toBe(404)
      await db.taskSpriteReportShare.update({where:{id:row.id},data:{expiresAt:new Date(0)}})
      expect((await read(token)).status).toBe(404)
      const permanent = await (await request('POST','',0,{...draft,days:null})).json()
      expect((await (await read(permanent.token)).json()).expiresAt).toBeNull()
      await db.taskSpriteLicense.update({where:{id:license.id},data:{revokedAt:new Date()}})
      expect((await request('POST','',0,draft)).status).toBe(403)
      const [item] = await (await request('GET','',0)).json()
      expect((await request('DELETE','/'+item.id,0)).status).toBe(204)
      expect((await read(permanent.token)).status).toBe(404)
    } finally {
      await app.close()
      await db.taskSpriteAccount.deleteMany({where:{userId:accountId}})
      await db.user.deleteMany({where:{id:{in:users}}})
      await db.$disconnect()
      vi.unstubAllEnvs()
    }
  })
})

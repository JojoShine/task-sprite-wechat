import { TaskPetService } from './task-pet.service.js'
import { FilesService } from '../../files/files.service.js'
import { PNG } from 'pngjs'
import { TaskChangesService } from './task-changes.service.js'
import 'reflect-metadata'
import { TaskBreakdownService } from './task-breakdown.service.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { SignJWT } from 'jose'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { AccessGuard } from '../../auth/access.guard.js'
import { hashToken } from '../../auth/session.service.js'
import { TaskSpriteController } from './task-sprite.controller.js'
import { TaskSyncService } from './task-sync.service.js'
import { TaskDeviceService } from './task-device.service.js'
import { TaskSyncGuard, TaskDeviceRevokeGuard } from './task-sync.guard.js'
import { TaskReportEmailService } from './task-report-email.service.js'
import { MockReportMailTransport, TASK_SPRITE_MAIL_TRANSPORT } from './task-report-mailer.js'
describe.skipIf(!process.env.TEST_DATABASE_URL)('Task Sprite HTTP authorization', () => {
  it('shares licensed tasks across desktop and OpenIDs, fences other codes, and removes the binding bypass', async () => {
    const secret='task-sprite-http-test-secret-32-characters', previous=process.env.JWT_SECRET
    process.env.JWT_SECRET=secret
    const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:process.env.TEST_DATABASE_URL!})})
    const users=await Promise.all([0,1,2,3,4].map(()=>prisma.user.create({data:{wechatOpenId:'http-test-'+randomUUID()}})))
    const accounts:string[]=[]
    const codes:string[]=[]
    for(let i=0;i<2;i++) {
      const code='TS-'+Array.from(randomBytes(24),n=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n%32]).join('').match(/.{4}/g)!.join('-')
      const account=await prisma.taskSpriteAccount.create({data:{userId:randomUUID()}});accounts.push(account.userId);codes.push(code)
      await prisma.taskSpriteLicense.create({data:{accountId:account.userId,codeHash:hashToken(code.replace(/-/g,'')),codeHint:code.slice(-4),expiresAt:new Date(Date.now()+86400000)}})
    }
    @Module({controllers:[TaskSpriteController],providers:[TaskPetService,{provide:FilesService,useValue:{readUrl:async()=>({url:"https://example.test/pet.png"})}},TaskChangesService,TaskBreakdownService,TaskReportEmailService,{provide:TASK_SPRITE_MAIL_TRANSPORT,useValue:new MockReportMailTransport()},AccessGuard,TaskSyncGuard,TaskDeviceRevokeGuard,TaskSyncService,TaskDeviceService,{provide:PRISMA,useValue:prisma}]})
    class TestModule {}
    const app=await NestFactory.create(TestModule,{logger:false});await app.listen(0)
    const url=`${await app.getUrl()}/task-sprite`
    const tokens=await Promise.all(users.map(user=>new SignJWT({token_use:'miniapp'}).setProtectedHeader({alg:'HS256'}).setSubject(user.id).setExpirationTime('5m').sign(new TextEncoder().encode(secret))))
    const request=(path:string,auth?:string,body?:unknown,method='POST',account?:string)=>fetch(url+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:`Bearer ${auth}`} :{}),...(account?{'X-Task-Sprite-Account':account}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
    const empty={cursor:0,mutations:[]}
    try {
      expect((await request('/changes/wait',undefined,{cursor:0})).status).toBe(401)
      expect((await request('/sync',undefined,empty)).status).toBe(401)
      expect((await request('/sync','forged',empty)).status).toBe(401)
      expect((await request('/sync',tokens[0],empty)).status).toBe(403)
      expect(await (await request('/licenses/current',tokens[0],undefined,'GET')).json()).toBeNull()
      for(const path of ['/device-bindings','/device-bindings/inspect','/device-bindings/confirm','/device-bindings/test/poll'])expect((await request(path,tokens[0],{})).status).toBe(404)
      for(let i=0;i<3;i++)expect((await request('/licenses/claim',tokens[i],{code:codes[i===2?1:0]})).status).toBe(200)
      vi.stubEnv('TASK_SPRITE_LICENSE_ENCRYPTION_KEY', 'ab'.repeat(32))
      expect((await request('/licenses/issue')).status).toBe(401)
      expect(await (await request('/licenses/issue',tokens[0])).json()).toMatchObject({code:null,license:{accountId:accounts[0]}})
      const issuance = await Promise.all([request('/licenses/issue',tokens[3]),request('/licenses/issue',tokens[3]),request('/licenses/issue',tokens[4])])
      const [first,repeated,other] = await Promise.all(issuance.map(response => response.json()))
      for (const receipt of [first,other]) if (receipt.license?.accountId) accounts.push(receipt.license.accountId)
      for (const response of issuance) {
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
      }
      expect(first).toEqual(repeated)
      expect(first.code).toMatch(/^TS(?:-[A-HJ-NP-Z2-9]{4}){6}$/)
      expect(first.code).not.toBe(other.code)
      expect(first.license.accountId).not.toBe(other.license.accountId)
      expect(await (await request('/licenses/current',tokens[3],undefined,'GET')).json()).toEqual(first.license)
      const selfIssuedDesktop = await request('/licenses/activate',undefined,{code:first.code,installationId:randomUUID(),deviceName:'Self-issued desktop'})
      expect(selfIssuedDesktop.status).toBe(200)
      expect(await selfIssuedDesktop.json()).toMatchObject({accountId:first.license.accountId,license:{devicesUsed:1}})
      expect(await prisma.user.findUnique({where:{id:users[3].id},select:{phoneNumber:true}})).toEqual({phoneNumber:null})
      const activated=await request('/licenses/activate',undefined,{code:codes[0],installationId:randomUUID(),deviceName:'Test desktop'})
      expect(activated.status).toBe(200)
      const device=await activated.json() as {deviceToken:string}
      expect((await request('/sync',tokens[0],{...empty,userId:randomUUID()})).status).toBe(400)
      expect((await request('/sync',device.deviceToken,empty,'POST',accounts[1])).status).toBe(403)
      expect((await request('/sync',tokens[0],empty,'POST',users[0].id)).status).toBe(403)
      expect((await request('/changes/wait',device.deviceToken,{cursor:0},'POST',accounts[1])).status).toBe(403)
      expect((await request('/changes/wait',device.deviceToken,{cursor:-1},'POST',accounts[0])).status).toBe(400)
      const id=randomUUID(), task={id,title:'Shared task',description:'',priority:'med',status:'todo',dueDate:null,dueTime:null,createdAt:'2026-11-14T00:00:00Z',updatedAt:'2026-11-14T00:00:00Z',startedAt:null,completedAt:null,inProgress:false}
      expect((await request('/sync',device.deviceToken,{cursor:0,mutations:[{mutationId:randomUUID(),taskId:id,baseRevision:0,deleted:false,task}]},'POST',accounts[0])).status).toBe(200)
      expect(await (await request('/changes/wait',device.deviceToken,{cursor:0},'POST',accounts[0])).json()).toEqual({revision:1,changed:true})
      for(const token of tokens.slice(0,2))expect(await (await request('/sync',token,empty,'POST',accounts[0])).json()).toMatchObject({changes:[{task:{title:'Shared task'}}]})
      expect(await (await request('/sync',tokens[2],empty,'POST',accounts[1])).json()).toMatchObject({changes:[]})
      vi.stubEnv('ARK_API_KEY', 'fixture-only')
      const png = new PNG({ width: 32, height: 32 })
      png.data.fill(0)
      for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) png.data.set([171, 123, 70, 255], (y * 32 + x) * 4)
      const generated = PNG.sync.write(png).toString('base64')
      app.get(TaskPetService).fetcher = vi.fn(async () => Response.json({ data: [{ b64_json: generated }] }))
      expect(await (await request('/pet',tokens[0],undefined,'GET',accounts[0])).json())
        .toMatchObject({quota:{remaining:5,limit:5}})
      const started = await request('/pet/generate', tokens[0], {fileId:randomUUID()}, 'POST', accounts[0])
      expect(started.status).toBe(201)
      const generatedPet = await started.json()
      expect(generatedPet).toMatchObject({quota:{remaining:4,limit:5}})
      const { id: petId } = generatedPet
      expect((await request('/pet/generation/'+petId, tokens[1], undefined, 'GET', accounts[0])).status).toBe(404)
      expect((await request('/pet/select', tokens[2], {id:petId}, 'POST', accounts[1])).status).toBe(404)
      await vi.waitFor(async () => {
        const draft = await (await request('/pet/generation/'+petId, tokens[0], undefined, 'GET', accounts[0])).json()
        expect(draft.status).toBe('ready')
        const preview = PNG.sync.read(Buffer.from(draft.image, 'base64'))
        expect([preview.width, preview.height, preview.data[3]]).toEqual([96, 96, 0])
      })
      expect((await request('/pet/select', tokens[0], {id:petId,name:'超'.repeat(25)}, 'POST', accounts[0])).status).toBe(400)
      const named = await request('/pet/select', tokens[0], {id:petId,name:'  核桃  '}, 'POST', accounts[0])
      expect(named.status).toBe(201)
      expect(await named.json()).toMatchObject({id:petId,name:'核桃',library:[{id:petId,name:'核桃'}]})
      const changed = await (await request('/sync', device.deviceToken, { ...empty, cursor: 1, petImageId: '' }, 'POST', accounts[0])).json()
      expect(changed).toMatchObject({ cursor: 2, changes: [], petImage: { id:petId, png: expect.any(String) } })
      const unchanged = await (await request('/sync', device.deviceToken, { ...empty, cursor: 2, petImageId: petId }, 'POST', accounts[0])).json()
      expect(unchanged.petImage).toBeUndefined()
      expect((await request('/pet/generate', tokens[2], {petId}, 'POST', accounts[1])).status).toBe(409)
      const reference = changed.petImage.png
      const renderPose = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
        const body = JSON.parse(options?.body as string)
        expect(body.image).toBe(`data:image/png;base64,${reference}`)
        const frames: Record<string, number> = { '向前微探': 35, '抬头睁大眼睛': 70, '抬起一只前爪': 105, '闭眼': 140 }
        const color = Object.entries(frames).find(([key]) => body.prompt.includes(key))?.[1]
        if (!color) throw new Error('Missing pose instructions')
        png.data[8 * 32 * 4 + 8 * 4] = color
        return Response.json({ data: [{ b64_json: PNG.sync.write(png).toString('base64') }] })
      })
      app.get(TaskPetService).fetcher = renderPose
      const job = await request('/pet/generate', tokens[0], {petId}, 'POST', accounts[0])
      expect(job.status).toBe(201)
      const generatedActions = await job.json()
      expect(generatedActions).toMatchObject({quota:{remaining:3,limit:5}})
      const { id: poseId } = generatedActions
      let expectedPoses: Record<string, string> | undefined
      await vi.waitFor(async () => {
        const draft = await (await request('/pet/generation/'+poseId, tokens[0], undefined, 'GET', accounts[0])).json()
        expect(draft.status).toBe('ready')
        expect(draft.image).toBe(reference)
        expect(Object.keys(draft.poses).sort()).toEqual(['celebrate','reminder','rest','working'])
        expect(new Set(Object.values(draft.poses)).size).toBe(4)
        expectedPoses = draft.poses
      })
      expect(renderPose).toHaveBeenCalledTimes(4)
      expect((await (await request('/pet', tokens[0], undefined, 'GET', accounts[0])).json()).id).toBe(petId)
      expect((await request('/pet/'+petId+'/name',tokens[2],{name:'不应改名'},'PATCH',accounts[1])).status).toBe(404)
      expect((await request('/pet/'+petId+'/name',tokens[0],{name:'   '},'PATCH',accounts[0])).status).toBe(400)
      const renamed = await request('/pet/'+petId+'/name',tokens[0],{name:'小核桃'},'PATCH',accounts[0])
      expect(renamed.status).toBe(200)
      expect(await renamed.json()).toMatchObject({id:petId,name:'小核桃',library:[{id:petId,name:'小核桃'}]})
      const savedActions = await request('/pet/select', tokens[0], {id:poseId}, 'POST', accounts[0])
      expect(savedActions.status).toBe(201)
      expect(await savedActions.json()).toMatchObject({id:poseId,name:'小核桃',library:[{id:poseId,name:'小核桃'}]})
      expect(await (await request('/sync', device.deviceToken, { ...empty, cursor: 2, petImageId: petId }, 'POST', accounts[0])).json())
        .toMatchObject({ cursor: 3, changes: [], petImage: { id:poseId, png: reference, poses: expectedPoses } })
      // Old desktop builds cached this image ID but did not understand poses.
      const repaired = await (await request('/sync', device.deviceToken, {
        ...empty, cursor: 3, petImageId: poseId
      }, 'POST', accounts[0])).json()
      expect(repaired).toMatchObject({ cursor: 3, changes: [], petImage: { id: poseId, png: reference, poses: expectedPoses } })
      const another = await prisma.taskSpritePet.create({ data: {
        accountId: accounts[0], ownerId: users[0].id, status: 'ready', image: expectedPoses!.rest
      } })
      const saved = await (await request('/pet/select', tokens[0], { id: another.id, saveOnly: true }, 'POST', accounts[0])).json()
      expect(saved).toMatchObject({ id: poseId, rotation: 'fixed', library: [{ id: poseId, hasPoses: true, name: '小核桃' }, { id: another.id, hasPoses: false, name: null }] })
      const rotating = await (await request('/pet/rotate', tokens[0], {}, 'POST', accounts[0])).json()
      expect(rotating).toMatchObject({ id: poseId, rotation: 'daily' })
      const ageRotation = (days: number) => prisma.taskSpriteAccount.update({
        where: { userId: accounts[0] }, data: { petRotationAt: new Date(Date.now() - days * 86_400_000) }
      })
      await ageRotation(1)
      expect(await (await request('/sync', device.deviceToken, { ...empty, cursor: 4, petImageId: poseId }, 'POST', accounts[0])).json())
        .toMatchObject({ cursor: 4, changes: [], petImage: { id: another.id, png: expectedPoses!.rest } })
      await ageRotation(2)
      expect(await (await request('/sync', device.deviceToken, { ...empty, cursor: 4, petImageId: another.id }, 'POST', accounts[0])).json())
        .toMatchObject({ cursor: 4, changes: [], petImage: { id: poseId, poses: expectedPoses } })
      const fixed = await (await request('/pet/select', tokens[0], { id: another.id }, 'POST', accounts[0])).json()
      expect(fixed).toMatchObject({ id: another.id, rotation: 'fixed' })
      const reset = await (await request('/pet/select', tokens[0], {id:null}, 'POST', accounts[0])).json()
      expect(reset).toMatchObject({ id: null, rotation: 'fixed', library: [{ id: poseId }, { id: another.id }] })
      expect(await (await request('/sync', device.deviceToken, { ...empty, cursor: 5, petImageId: another.id }, 'POST', accounts[0])).json())
        .toMatchObject({ cursor: 6, changes: [], petImage: { id:'', png:'' } })
      const unwanted = await prisma.taskSpritePet.create({data:{
        accountId:accounts[0], ownerId:users[0].id, status:'ready', image:reference
      }})
      expect((await request('/pet/generation/'+unwanted.id,tokens[1],undefined,'DELETE',accounts[0])).status).toBe(404)
      expect((await request('/pet/generation/'+unwanted.id,tokens[2],undefined,'DELETE',accounts[1])).status).toBe(404)
      expect((await request('/pet/'+unwanted.id,tokens[0],undefined,'DELETE',accounts[0])).status).toBe(404)
      expect((await request('/pet/generation/'+poseId,tokens[0],undefined,'DELETE',accounts[0])).status).toBe(404)
      const discarded = await request('/pet/generation/'+unwanted.id,tokens[0],undefined,'DELETE',accounts[0])
      expect(discarded.status).toBe(200)
      expect(await discarded.json()).toMatchObject({
        id:null, pendingId:null, library:[{id:poseId},{id:another.id}], quota:{remaining:1,limit:5}
      })
      expect(await prisma.taskSpritePet.findUnique({where:{id:unwanted.id}})).toMatchObject({status:'archived',image:null,poses:null})
      expect((await request('/pet/generation/'+unwanted.id,tokens[0],undefined,'DELETE',accounts[0])).status).toBe(200)
      await prisma.taskSpritePet.update({where:{id:unwanted.id},data:{createdAt:new Date(Date.now()-25*60*60_000)}})
      expect(await (await request('/pet',tokens[0],undefined,'GET',accounts[0])).json())
        .toMatchObject({quota:{remaining:2,limit:5}})

      expect((await request('/pet/rotate',tokens[0],{},'POST',accounts[0])).status).toBe(201)
      const deleted = await request('/pet/'+poseId,tokens[0],undefined,'DELETE',accounts[0])
      expect(deleted.status).toBe(200)
      expect(await deleted.json()).toMatchObject({id:another.id,rotation:'fixed',library:[{id:another.id}]})
      expect((await request('/pet/'+another.id,tokens[0],undefined,'DELETE',accounts[0])).status).toBe(200)
      expect(await (await request('/sync',device.deviceToken,{...empty,cursor:6,petImageId:another.id},'POST',accounts[0])).json())
        .toMatchObject({petImage:{id:'',png:''}})
      expect((await request('/devices',device.deviceToken,undefined,'GET')).status).toBe(401)
      expect(await (await request('/licenses/status',device.deviceToken,{})).json()).toMatchObject({accountId:accounts[0],devicesUsed:1})
      expect((await request('/device-session/revoke',device.deviceToken,{})).status).toBe(200)
      expect((await request('/sync',device.deviceToken,empty)).status).toBe(401)
      expect(await (await request('/sync',tokens[0],empty)).json()).toMatchObject({changes:[{task:{title:'Shared task'}}]})
      await prisma.taskSpriteLicense.update({where:{accountId:accounts[0]},data:{revokedAt:new Date()}})
      expect((await request('/sync',tokens[0],empty)).status).toBe(403)
      expect((await request('/decompose',tokens[0],{content:'test'})).status).toBe(403)
      // Verify bidirectional projectTag sync over HTTP on accounts[1] (desktop device + miniapp token).
      const activated2=await request('/licenses/activate',undefined,{code:codes[1],installationId:randomUUID(),deviceName:'Project tag desktop'})
      expect(activated2.status).toBe(200)
      const device2=await activated2.json() as {deviceToken:string}
      const taggedId=randomUUID()
      const taggedTask={id:taggedId,title:'Tagged task',description:'',category:'work',projectTag:'  项目 A  ',priority:'med',status:'todo',dueDate:null,dueTime:null,createdAt:'2026-11-14T00:00:00Z',updatedAt:'2026-11-14T00:00:00Z',startedAt:null,completedAt:null,inProgress:false}
      const deskPush=await (await request('/sync',device2.deviceToken,{cursor:0,mutations:[{mutationId:randomUUID(),taskId:taggedId,baseRevision:0,deleted:false,task:taggedTask}]},'POST',accounts[1])).json()
      expect(deskPush.changes[0].task).toMatchObject({id:taggedId,projectTag:'项目 A',category:'work'})
      const miniPull=await (await request('/sync',tokens[2],{cursor:0,mutations:[]},'POST',accounts[1])).json()
      expect(miniPull.changes[0].task).toMatchObject({id:taggedId,projectTag:'项目 A'})
      const {projectTag:_omitted,...legacyUpdate}=taggedTask
      const legacyResp=await (await request('/sync',tokens[2],{cursor:miniPull.cursor,mutations:[{mutationId:randomUUID(),taskId:taggedId,baseRevision:miniPull.changes[0].revision,deleted:false,task:{...legacyUpdate,title:'Legacy title'}}]},'POST',accounts[1])).json()
      expect(legacyResp.changes[0].task).toMatchObject({title:'Legacy title',projectTag:'项目 A'})
      const clearResp=await (await request('/sync',tokens[2],{cursor:legacyResp.cursor,mutations:[{mutationId:randomUUID(),taskId:taggedId,baseRevision:legacyResp.changes[0].revision,deleted:false,task:{...legacyResp.changes[0].task,projectTag:null}}]},'POST',accounts[1])).json()
      expect(clearResp.changes[0].task.projectTag).toBeNull()
      const deskPull=await (await request('/sync',device2.deviceToken,{cursor:deskPush.cursor,mutations:[]},'POST',accounts[1])).json()
      expect(deskPull.changes.at(-1).task).toMatchObject({id:taggedId,projectTag:null})
    } finally {
      vi.unstubAllEnvs()
      await app.close();await prisma.taskSpriteAccount.deleteMany({where:{userId:{in:accounts}}});await prisma.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}});await prisma.$disconnect()
      if(previous===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=previous
    }
  }, 20000)
})

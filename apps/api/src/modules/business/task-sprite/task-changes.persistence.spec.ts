import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../../generated/prisma/client.js'
import { TaskSyncService } from './task-sync.service.js'
import { TaskChangesService } from './task-changes.service.js'
describe.skipIf(!process.env.TEST_DATABASE_URL)('committed workspace notifications', () => {
  it('delivers across listeners and suppresses replay, conflict, read and rollback notifications', async () => {
    const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:process.env.TEST_DATABASE_URL!})})
    const userId=randomUUID(), listener=new Client({connectionString:process.env.TEST_DATABASE_URL!}), notifications:string[]=[]
    await prisma.taskSpriteAccount.create({data:{userId}})
    await listener.connect();listener.on('notification', message=>notifications.push(message.payload!));await listener.query('LISTEN task_sprite_changes')
    const first=new TaskChangesService(prisma), second=new TaskChangesService(prisma), sync=new TaskSyncService(prisma)
    try {
      const id=randomUUID(), mutation={mutationId:randomUUID(),taskId:id,baseRevision:0,deleted:false,task:{id,title:'fixture',description:'',priority:'med',status:'todo',dueDate:null,dueTime:null,createdAt:'2026-11-14T00:00:00Z',updatedAt:'2026-11-14T00:00:00Z',startedAt:null,completedAt:null,inProgress:false}}
      const a=first.wait(userId,{cursor:0},new AbortController().signal), b=second.wait(userId,{cursor:0},new AbortController().signal)
      await sync.sync(userId,{cursor:0,mutations:[mutation]})
      expect(await a).toEqual({revision:1,changed:true});expect(await b).toEqual({revision:1,changed:true})
      await sync.sync(userId,{cursor:0,mutations:[mutation]})
      await sync.sync(userId,{cursor:0,mutations:[{...mutation,mutationId:randomUUID()}]})
      await sync.sync(userId,{cursor:0,mutations:[]})
      await expect(prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT pg_notify('task_sprite_changes', ${userId})::text`;throw new Error('rollback')})).rejects.toThrow('rollback')
      // Barrier: a later committed notification establishes delivery of prior commits.
      const barrier=new Promise<void>(resolve=>listener.on('notification', message=>{if(message.payload==='barrier')resolve()}))
      await prisma.$queryRaw`SELECT pg_notify('task_sprite_changes', 'barrier')::text`;await barrier
      expect(notifications.filter(value=>value===userId)).toEqual([userId])
    } finally {await first.onModuleDestroy();await second.onModuleDestroy();await listener.end();await prisma.taskSpriteAccount.delete({where:{userId}});await prisma.$disconnect()}
  },15000)
})

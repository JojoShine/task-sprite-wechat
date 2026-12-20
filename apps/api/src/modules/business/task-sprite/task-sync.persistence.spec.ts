import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../../generated/prisma/client.js'
import type { SpriteTask, SpriteMutation } from '@template/contracts'
import { TaskSyncService } from './task-sync.service.js'
const task = (id: string, extra: Partial<SpriteTask> = {}): SpriteTask => ({ id, title: id, description: '', priority: 'med', status: 'todo', dueDate: null, dueTime: null, createdAt: '2026-11-14T00:00:00Z', updatedAt: '2026-11-14T00:00:00Z', startedAt: null, completedAt: null, inProgress: false, ...extra })
const mutation = (value: SpriteTask, baseRevision = 0): SpriteMutation => ({ mutationId: randomUUID(), taskId: value.id, baseRevision, deleted: false, task: value })
describe.skipIf(!process.env.TEST_DATABASE_URL)('Task Sprite synchronization persistence', () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL! }) })
  const service = new TaskSyncService(prisma)
  const users: string[] = []
  async function user() { const value = await prisma.taskSpriteAccount.create({ data: { userId: randomUUID() } }); users.push(value.userId); return value.userId }
  afterEach(async () => { for (const id of users.splice(0)) await prisma.taskSpriteAccount.delete({ where: { userId: id } }) })
  afterAll(async () => { await prisma.$disconnect() })
  it('isolates users, deduplicates retries and accepts the last submitted task version', async () => {
    const a = await user(), b = await user(), change = mutation(task(randomUUID()))
    const first = await service.sync(a, { cursor: 0, mutations: [change] })
    const retry = await service.sync(a, { cursor: 0, mutations: [change] })
    expect(retry.results).toEqual(first.results)
    expect((await service.sync(b, { cursor: 0, mutations: [] })).changes).toEqual([])
    const stale = await service.sync(a, { cursor: 0, mutations: [mutation(task(change.taskId, { title: '过期修改' }))] })
    expect(stale.results[0]).toMatchObject({status:'accepted'});expect(stale.changes[0].task?.title).toBe('过期修改')
  })
  it('accepts simultaneous starts for parallel tasks', async () => {
    const id = await user()
    const requests = ['a','b'].map(title => service.sync(id, { cursor: 0, mutations: [mutation(task(randomUUID(), { title, inProgress: true, startedAt: '2026-11-14T01:00:00Z' }))] }))
    const results = (await Promise.all(requests)).flatMap(value => value.results)
    expect(results.filter(value => value.status === 'accepted')).toHaveLength(2)
    expect(results.filter(value => value.status === 'conflict')).toHaveLength(0)
  })
  it('applies deletion and a later resubmission in server arrival order', async () => {
    const id = await user(), t = task(randomUUID()), first = await service.sync(id, { cursor: 0, mutations: [mutation(t)] })
    const remove: SpriteMutation = { mutationId: randomUUID(), taskId: t.id, baseRevision: first.changes[0].revision, deleted: true, task: null }
    const deleted = await service.sync(id, { cursor: first.cursor, mutations: [remove] })
    expect(deleted.changes[0]).toMatchObject({ deleted: true, task: null })
    expect((await service.sync(id, { cursor: 0, mutations: [mutation(t)] })).results[0].status).toBe('accepted')
  })
  it('preserves labels from legacy clients and rejects unsupported category values',async()=>{
    const id=await user(),value=task(randomUUID(),{category:'work'});
    const first=await service.sync(id,{cursor:0,mutations:[mutation(value)]});
    expect(first.changes[0].task?.category).toBe('work');
    const legacy=task(value.id,{title:'legacy text edit'});
    const updated=await service.sync(id,{cursor:first.cursor,mutations:[mutation(legacy,first.changes[0].revision)]});
    expect(updated.changes[0].task?.category).toBe('work');
    const cleared=await service.sync(id,{cursor:updated.cursor,mutations:[mutation({...legacy,category:null},updated.changes[0].revision)]});
    expect(cleared.changes[0].task?.category).toBeNull();
    await expect(service.sync(id,{cursor:0,mutations:[mutation({...value,category:'finance' as never})]})).rejects.toThrow();
  })

  it('roundtrips activity history and preserves it for legacy edits',async()=>{
    const id=await user(),activityLog=[{id:randomUUID(),action:'paused' as const,at:'2026-11-14T01:00:00Z'}],value=task(randomUUID(),{activityLog})
    const first=await service.sync(id,{cursor:0,mutations:[mutation(value)]})
    expect(first.changes[0].task?.activityLog).toEqual(activityLog)
    const legacy=task(value.id,{title:'legacy edit'})
    const next=await service.sync(id,{cursor:first.cursor,mutations:[mutation(legacy,first.changes[0].revision)]})
    expect(next.changes[0].task?.activityLog).toEqual(activityLog)
  })

  it('records legacy completion reopen and resume without resetting the first start',async()=>{
    const id=await user(),start='2026-11-14T01:00:00Z',value=task(randomUUID(),{inProgress:true,startedAt:start})
    let result=await service.sync(id,{cursor:0,mutations:[mutation(value)]})
    const update=async(extra:Partial<SpriteTask>)=>{result=await service.sync(id,{cursor:result.cursor,mutations:[mutation({...value,...extra},result.changes[0].revision)]});return result.changes[0].task!}
    let saved=await update({inProgress:false,status:'completed',completedAt:'2026-11-14T01:10:00Z',updatedAt:'2026-11-14T01:10:00Z'})
    expect(saved.activityLog?.map(event=>event.action)).toEqual(['started','completed'])
    saved=await update({inProgress:false,startedAt:null,completedAt:null,updatedAt:'2026-11-14T02:00:00Z'})
    expect(saved.startedAt).toBe(start)
    expect(saved.activityLog?.map(event=>event.action)).toEqual(['started','completed','reopened'])
    saved=await update({startedAt:start,updatedAt:'2026-11-14T03:00:00Z',activityLog:[]})
    expect(saved.activityLog?.at(-1)?.at).toBe('2026-11-14T03:00:00Z')
    expect(saved.startedAt).toBe(start)
    expect(saved.activityLog?.map(event=>event.action)).toEqual(['started','completed','reopened','resumed'])
    saved=await update({inProgress:false,updatedAt:'2026-11-14T03:10:00Z'})
    expect(saved.activityLog?.map(event=>event.action)).toEqual(['started','completed','reopened','resumed','paused'])
  })

  it('seeds the first interval when importing a completed task from a legacy client',async()=>{
    const id=await user(),value=task(randomUUID(),{status:'completed',startedAt:'2026-11-14T01:00:00Z',completedAt:'2026-11-14T01:10:00Z'})
    const result=await service.sync(id,{cursor:0,mutations:[mutation(value)]})
    expect(result.changes[0].task?.activityLog?.map(event=>event.action)).toEqual(['started','completed'])
  })

  it('roundtrips waiting and working independently, including remote pause and completion',async()=>{
    const id=await user(),a=task(randomUUID(),{inProgress:true,executionState:'working'}),b=task(randomUUID(),{inProgress:true,executionState:'waiting'})
    const first=await service.sync(id,{cursor:0,mutations:[mutation(a),mutation(b)]})
    expect(first.results.every(r=>r.status==='accepted')).toBe(true)
    const received=await service.sync(id,{cursor:0,mutations:[]})
    expect(received.changes.map(c=>c.task?.executionState)).toEqual(['working','waiting'])
    const paused=await service.sync(id,{cursor:first.cursor,mutations:[mutation({...a,inProgress:false,executionState:'idle'},first.changes[0].revision)]})
    expect(paused.changes[0].task).toMatchObject({inProgress:false,executionState:'idle'})
    const completed=await service.sync(id,{cursor:paused.cursor,mutations:[mutation({...b,status:'completed',completedAt:'2026-11-14T02:00:00Z',inProgress:false,executionState:'idle'},first.changes[1].revision)]})
    expect(completed.changes[0].task).toMatchObject({status:'completed',executionState:'idle'})
    expect((await service.sync(id,{cursor:0,mutations:[]})).changes).toHaveLength(2)
  })

  it('syncs followup creation and deletion while legacy edits retain existing records',async()=>{
    const id=await user(),step={id:randomUUID(),content:'已联系，等待反馈',createdAt:'2026-11-14T01:00:00Z'},value=task(randomUUID(),{inProgress:true,executionState:'waiting',followUps:[step]})
    const first=await service.sync(id,{cursor:0,mutations:[mutation(value)]})
    expect(first.changes[0].task?.followUps).toEqual([step])
    const {followUps,...legacy}=value
    const next=await service.sync(id,{cursor:first.cursor,mutations:[mutation({...legacy,title:'修改标题'},first.changes[0].revision)]})
    expect(next.changes[0].task?.followUps).toEqual([step])
    const deleted=await service.sync(id,{cursor:next.cursor,mutations:[mutation({...next.changes[0].task!,followUps:[]},next.changes[0].revision)]})
    expect(deleted.changes[0].task?.followUps).toEqual([])
  })

  it('acknowledges unchanged task writes without advancing the cloud revision',async()=>{
    const id=await user(),value=task(randomUUID(),{executionState:'idle',followUps:[]})
    const first=await service.sync(id,{cursor:0,mutations:[mutation(value)]})
    const same=await service.sync(id,{cursor:first.cursor,mutations:[mutation(first.changes[0].task!,first.changes[0].revision)]})
    expect(same.cursor).toBe(first.cursor);expect(same.changes).toEqual([])
    expect(same.results[0]).toMatchObject({status:'accepted',revision:first.changes[0].revision})
  })

  it('syncs projectTag create, update, legacy omission preservation, and explicit null clear',async()=>{
    const id=await user(),value=task(randomUUID(),{category:'work',projectTag:'  项目 A  '})
    const created=await service.sync(id,{cursor:0,mutations:[mutation(value)]})
    expect(created.changes[0].task).toMatchObject({category:'work',projectTag:'项目 A'})

    // Edit project A -> project B while preserving category
    const switched=await service.sync(id,{cursor:created.cursor,mutations:[mutation({...created.changes[0].task!,projectTag:'项目 B'},created.changes[0].revision)]})
    expect(switched.changes[0].task).toMatchObject({category:'work',projectTag:'项目 B'})

    // Legacy client omits projectTag key: server must preserve existing '项目 B'
    const legacyPayload=task(value.id,{title:'旧客户端改标题',category:'work'})
    expect('projectTag' in legacyPayload).toBe(false)
    const afterLegacy=await service.sync(id,{cursor:switched.cursor,mutations:[mutation(legacyPayload,switched.changes[0].revision)]})
    expect(afterLegacy.changes[0].task).toMatchObject({title:'旧客户端改标题',category:'work',projectTag:'项目 B'})

    // New client explicitly clears with null
    const cleared=await service.sync(id,{cursor:afterLegacy.cursor,mutations:[mutation({...afterLegacy.changes[0].task!,projectTag:null},afterLegacy.changes[0].revision)]})
    expect(cleared.changes[0].task?.projectTag).toBeNull()
    expect(cleared.changes[0].task?.category).toBe('work')

    // Re-tag and explicitly clear via whitespace string -> normalized to null
    const retagged=await service.sync(id,{cursor:cleared.cursor,mutations:[mutation({...cleared.changes[0].task!,projectTag:'项目 C'},cleared.changes[0].revision)]})
    expect(retagged.changes[0].task?.projectTag).toBe('项目 C')
    const clearedBySpace=await service.sync(id,{cursor:retagged.cursor,mutations:[mutation({...retagged.changes[0].task!,projectTag:'   '},retagged.changes[0].revision)]})
    expect(clearedBySpace.changes[0].task?.projectTag).toBeNull()

    // Untagged legacy task reads and writes normally
    const untagged=task(randomUUID(),{title:'无项目任务'})
    const savedUntagged=await service.sync(id,{cursor:clearedBySpace.cursor,mutations:[mutation(untagged)]})
    expect(savedUntagged.changes[0].task?.projectTag).toBeNull()
    const fetched=await service.sync(id,{cursor:0,mutations:[]})
    expect(fetched.changes).toHaveLength(2)
  })

})

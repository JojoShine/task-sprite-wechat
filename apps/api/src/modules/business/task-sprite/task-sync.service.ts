import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import type { SpriteTask, SpriteTaskActivity, SpriteChange, SpriteMutationResult, SpriteSyncResponse, SpritePetPoses } from '@template/contracts'
import { Prisma, type PrismaClient, type TaskSpriteTask } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { activePetId } from './task-pet-rotation.js'
import { validateSyncRequest } from './task-sync.validation.js'
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
const change = (row: TaskSpriteTask | null, taskId: string): SpriteChange => row ? { taskId: row.id, revision: row.revision, deleted: row.deleted, task: row.payload as unknown as SpriteTask | null } : { taskId, revision: 0, deleted: true, task: null }
function preserveHistory(task: SpriteTask, old: SpriteTask | null): SpriteTask {
  const activityLog = [...(old?.activityLog || [])]
  const append = (action: SpriteTaskActivity['action'], at: string) => activityLog.push({id:randomUUID(),action,at})
  if (!activityLog.length && old?.startedAt) {
    append('started',old.startedAt)
    if (old.completedAt) append('completed',old.completedAt)
    else if (!old.inProgress) append('paused',old.updatedAt)
  }
  if (!old && !task.activityLog?.length && task.startedAt && !task.inProgress) {
    append('started',task.startedAt)
    if (task.status!=='completed') append('paused',task.updatedAt)
  }
  const ids = new Set(activityLog.map(event=>event.id.toLowerCase()))
  for (const event of task.activityLog || []) {
    if (!ids.has(event.id.toLowerCase())) { activityLog.push(event); ids.add(event.id.toLowerCase()) }
  }
  if (!task.activityLog?.length) {
    const last = activityLog.at(-1)?.action
    if (old?.completedAt && (last==='started'||last==='resumed')) append('completed',old.completedAt)
    if (task.status==='completed' && old?.status!=='completed') append('completed',task.completedAt!)
    else if (old?.status==='completed' && task.status==='todo') append('reopened',task.updatedAt)
    if (task.inProgress && !old?.inProgress) append(old?.startedAt?'resumed':'started',old?.startedAt ? task.updatedAt : task.startedAt || task.updatedAt)
    else if (old?.inProgress && !task.inProgress && task.status==='todo') append('paused',task.updatedAt)
  }
  return {...task,startedAt:old?.startedAt || task.startedAt,activityLog}
}
@Injectable()
export class TaskSyncService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  async sync(userId: string, value: unknown): Promise<SpriteSyncResponse> {
    const request = validateSyncRequest(value)
    await this.prisma.taskSpriteAccount.upsert({ where: { userId }, create: { userId }, update: {} })
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${userId}::uuid FOR UPDATE`)
      const results: SpriteMutationResult[] = []
      let changed = false
      for (const mutation of request.mutations) {
        const receipt = await tx.taskSpriteReceipt.findUnique({ where: { userId_mutationId: { userId, mutationId: mutation.mutationId } } })
        if (receipt) { results.push(receipt.result as unknown as SpriteMutationResult); continue }
        const old = await tx.taskSpriteTask.findUnique({ where: { userId_id: { userId, id: mutation.taskId } } })
        const previous = old?.payload as unknown as SpriteTask | null
        const executionState = !mutation.task?.inProgress ? 'idle' : (mutation.task.executionState !== 'idle' ? mutation.task.executionState : undefined) ?? (previous?.inProgress ? previous.executionState : undefined) ?? 'working'
        const candidate = { deleted: mutation.deleted, inProgress: mutation.task?.inProgress ?? false, payload: mutation.task ? json({ ...preserveHistory(mutation.task, previous), executionState, followUps:mutation.task.followUps ?? previous?.followUps ?? [], category: mutation.task.category === undefined ? (old?.payload as {category?:string|null} | null)?.category ?? null : mutation.task.category, projectTag: mutation.task.projectTag === undefined ? (old?.payload as {projectTag?:string|null} | null)?.projectTag ?? null : mutation.task.projectTag }) : Prisma.DbNull }
        if (old && old.deleted === candidate.deleted && old.inProgress === candidate.inProgress && (candidate.deleted || isDeepStrictEqual(old.payload,candidate.payload))) {
          if (candidate.deleted) {
            await tx.taskSpriteLibraryArtifact.updateMany({ where: { accountId: userId, taskId: mutation.taskId }, data: { taskId: null } })
          }
          const result:SpriteMutationResult={mutationId:mutation.mutationId,taskId:mutation.taskId,status:'accepted',revision:old.revision}
          await tx.taskSpriteReceipt.create({data:{userId,mutationId:mutation.mutationId,result:json(result)}});results.push(result);continue
        }
        changed = true
        const state = await tx.taskSpriteAccount.update({ where:{userId},data:{revision:{increment:1}} })
        const data = {...candidate,revision:state.revision}
        await tx.taskSpriteTask.upsert({ where: { userId_id: { userId, id: mutation.taskId } }, create: { userId, id: mutation.taskId, ...data }, update: data })
        if (candidate.deleted) {
          await tx.taskSpriteLibraryArtifact.updateMany({ where: { accountId: userId, taskId: mutation.taskId }, data: { taskId: null } })
        }
        const result: SpriteMutationResult = { mutationId: mutation.mutationId, taskId: mutation.taskId, status: 'accepted', revision: state.revision }
        await tx.taskSpriteReceipt.create({ data: { userId, mutationId: mutation.mutationId, result: json(result) } }); results.push(result)
      }
      if (changed) await tx.$queryRaw(Prisma.sql`SELECT pg_notify('task_sprite_changes', ${userId})::text`)
      const rows = await tx.taskSpriteTask.findMany({ where: { userId, revision: { gt: request.cursor } }, orderBy: { revision: 'asc' }, take: 201 })
      const changes = rows.slice(0,200).map(row => change(row, row.id))
      const account = await tx.taskSpriteAccount.findUniqueOrThrow({ where: { userId }, select: { revision: true, petImageId: true, petRotationAt: true } })
      const hasMore = rows.length > 200
      const cursor = hasMore ? changes.at(-1)!.revision : Math.max(request.cursor, account.revision)
      if (request.petImageId === undefined) return { results, changes, cursor, hasMore }
      const imageId = await activePetId(tx, userId, account)
      const cached = request.petImageId === (imageId ?? '')
      // A desktop upgraded from an image-only build may know the ID but still
      // lack the pose files. Repair that on an empty sync without resending tasks.
      if (cached && (!imageId || request.mutations.length || changes.length)) return { results, changes, cursor, hasMore }
      const pet = imageId
        ? await tx.taskSpritePet.findFirst({
          where: { id: imageId, ...(cached ? { poses: { not: Prisma.DbNull } } : {}) },
          select: { id: true, image: true, poses: true }
        })
        : null
      if (cached && !pet?.image) return { results, changes, cursor, hasMore }
      const petImage = pet?.image ? { id: pet.id, png: pet.image, ...(pet.poses ? { poses: pet.poses as SpritePetPoses } : {}) } : { id: '', png: '' }
      return { results, changes, cursor, hasMore, petImage }
    }, { timeout: 15000 })
  }
}

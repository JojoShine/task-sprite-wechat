import { BadRequestException } from '@nestjs/common'
import type { SpriteTask, SpriteSyncRequest } from '@template/contracts'
const invalid = (): never => { throw new BadRequestException('Invalid task synchronization request') }
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)
const time = (value: unknown): boolean => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
export function validateSyncRequest(value: unknown): SpriteSyncRequest {
  const input = record(value)
  if (Object.keys(input).some(key => !['cursor', 'mutations', 'petImageId'].includes(key)) || !Number.isSafeInteger(input.cursor) || Number(input.cursor) < 0 || !Array.isArray(input.mutations) || input.mutations.length > 50) return invalid()
  const mutations = input.mutations.map(raw => {
    const mutation = record(raw)
    if (Object.keys(mutation).some(key => !['mutationId','taskId','baseRevision','deleted','task'].includes(key)) || !id(mutation.mutationId) || !id(mutation.taskId) || !Number.isSafeInteger(mutation.baseRevision) || Number(mutation.baseRevision) < 0 || typeof mutation.deleted !== 'boolean') return invalid()
    if (mutation.deleted) { if (mutation.task !== null) return invalid(); return { mutationId: mutation.mutationId, taskId: mutation.taskId, baseRevision: Number(mutation.baseRevision), deleted: true, task: null } }
    const task = record(mutation.task)
    const keys = ['id','title','description','priority','status','dueDate','dueTime','createdAt','updatedAt','startedAt','completedAt','inProgress','executionState','followUps','category','projectTag','activityLog']
    if (Object.keys(task).some(key => !keys.includes(key)) || task.id !== mutation.taskId || typeof task.title !== 'string' || !task.title.trim() || [...task.title.trim()].length > 200 || typeof task.description !== 'string' || [...task.description].length > 10000) return invalid()
    if (task.activityLog !== undefined) {
      if (!Array.isArray(task.activityLog)) return invalid()
      const ids = new Set<string>()
      for (const rawEvent of task.activityLog) {
        const event = record(rawEvent)
        if (Object.keys(event).some(key => !['id','action','at'].includes(key)) || typeof event.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.id) || ids.has(event.id.toLowerCase()) || typeof event.action !== 'string' || !['started','paused','resumed','completed','reopened'].includes(event.action)) return invalid()
        if (typeof event.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(event.at) || !Number.isFinite(Date.parse(event.at))) return invalid()
        const [year,month,day] = event.at.slice(0,10).split('-').map(Number)
        if (Number(event.at.slice(11,13)) > 23 || Number(event.at.slice(14,16)) > 59 || Number(event.at.slice(17,19)) > 59) return invalid()
        if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year,month,0)).getUTCDate()) return invalid()
        ids.add(event.id.toLowerCase())
      }
    }
    if (task.followUps !== undefined) {
      if (!Array.isArray(task.followUps)) return invalid()
      const ids = new Set<string>()
      for (const raw of task.followUps) {
        const step = record(raw)
        if (Object.keys(step).some(key=>!['id','content','createdAt'].includes(key)) || !id(step.id) || ids.has(step.id) || typeof step.content!=='string' || !step.content.trim() || [...step.content].length>2000 || !time(step.createdAt)) return invalid()
        ids.add(step.id)
      }
    }
    if (task.category !== undefined && task.category !== null && !['work','life'].includes(String(task.category))) return invalid()
    let projectTag: string | null | undefined = undefined
    if (task.projectTag !== undefined) {
      if (task.projectTag === null) {
        projectTag = null
      } else if (typeof task.projectTag === 'string') {
        const trimmed = task.projectTag.trim()
        if (/[\r\n]/.test(trimmed) || [...trimmed].length > 40) return invalid()
        projectTag = trimmed || null
      } else {
        return invalid()
      }
    }
    if (!['high','med','low'].includes(String(task.priority)) || !['todo','completed'].includes(String(task.status)) || typeof task.inProgress !== 'boolean' || (task.inProgress && task.status !== 'todo')) return invalid()
    if (task.executionState !== undefined && (!['idle','working','waiting'].includes(String(task.executionState)))) return invalid()
    if (!time(task.createdAt) || !time(task.updatedAt) || (task.startedAt !== null && !time(task.startedAt)) || (task.completedAt !== null && !time(task.completedAt)) || (task.status === 'completed') !== Boolean(task.completedAt)) return invalid()
    if (task.dueDate !== null && (typeof task.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate) || !Number.isFinite(Date.parse(task.dueDate)) || new Date(task.dueDate).toISOString().slice(0,10) !== task.dueDate)) return invalid()
    if (![null,'12:00','17:00'].includes(task.dueTime as null) || (task.dueTime && !task.dueDate)) return invalid()
    const normalizedTask: Record<string, unknown> = { ...task, title: task.title.trim() }
    if (projectTag !== undefined) normalizedTask.projectTag = projectTag
    return { mutationId: mutation.mutationId, taskId: mutation.taskId, baseRevision: Number(mutation.baseRevision), deleted: false, task: normalizedTask as unknown as SpriteTask }
  })
  if (new Set(mutations.map(m => m.mutationId)).size !== mutations.length || new Set(mutations.map(m => m.taskId)).size !== mutations.length) return invalid()
  const petImageId = input.petImageId
  if (petImageId !== undefined && petImageId !== '' && (typeof petImageId !== 'string' || !/^[\da-f-]{36}$/i.test(petImageId))) return invalid()
  return { cursor: Number(input.cursor), mutations, petImageId: petImageId as string | undefined }
}

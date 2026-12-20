import type { SpriteTask, SpriteSyncResponse } from '@template/contracts'
import { emptyState, editTask, syncBatch, applySync } from './state'
const task = (id: string, extra: Partial<SpriteTask> = {}): SpriteTask => ({ id, title: id, description: '', priority: 'med', status: 'todo', dueDate: null, dueTime: null, createdAt: '2026-11-14T00:00:00Z', updatedAt: '2026-11-14T00:00:00Z', startedAt: null, completedAt: null, inProgress: false, ...extra })
const response = (extra: Partial<SpriteSyncResponse>): SpriteSyncResponse => ({ results: [], changes: [], cursor: 0, hasMore: false, ...extra })
test('an acknowledgment cannot discard edits or deletion made while a request is in flight', () => {
  let state = editTask(emptyState(), task('a'), 'first')
  const sent = syncBatch(state)
  state = editTask(state, task('a', { title: 'newer' }), 'second')
  state = applySync(state, response({ results: [{ mutationId: sent[0].mutationId, taskId: 'a', status: 'accepted', revision: 1 }], changes: [{ taskId: 'a', revision: 1, deleted: false, task: task('a') }], cursor: 1 }))
  expect(state.tasks.a.task?.title).toBe('newer')
  expect(syncBatch(state)[0]).toMatchObject({ mutationId: 'second', baseRevision: 1, task: { title: 'newer' } })
  state = editTask(state, null, 'delete', 'a')
  expect(syncBatch(state)[0]).toMatchObject({ deleted: true, task: null })
})
test('automatically retries a legacy server rejection without asking for a version', () => {
  let state = editTask(emptyState(), task('a'), 'local')
  const remote = { taskId: 'a', revision: 2, deleted: false, task: task('a', { title: 'cloud' }) }
  state = applySync(state, response({ results: [{ mutationId: 'local', taskId: 'a', status: 'conflict', reason: 'revision_changed', remote }], changes: [remote], cursor: 2 }))
  expect(state.tasks.a.task?.title).toBe('a')
  expect(state.conflicts).toEqual({})
  expect(syncBatch(state)[0]).toMatchObject({ baseRevision: 2, task: { title: 'a' } })
  expect(syncBatch(state)[0].mutationId).not.toBe('local')
})
test('allows parallel active tasks and applies remote deletions', () => {
  let state = editTask(emptyState(), task('a', { inProgress: true, startedAt: '2026-11-14T00:00:00Z' }), 'one')
  state = editTask(state, task('b', { inProgress: true }), 'two')
  expect(syncBatch(state)).toHaveLength(2)
  state = applySync(emptyState(), response({ changes: [{ taskId: 'a', revision: 3, deleted: true, task: null }], cursor: 3 }))
  expect(state.tasks.a.task).toBeNull()
})
test('bounds requests by encoded size', () => {
  let state = emptyState()
  for (let i = 0; i < 10; i++) state = editTask(state, task(String(i), { description: '字'.repeat(10000) }), 'm' + i)
  expect(JSON.stringify({ cursor: state.cursor, mutations: syncBatch(state) }).length).toBeLessThanOrEqual(24000)
  expect(syncBatch(state).length).toBeGreaterThan(0)
  expect(syncBatch(state).length).toBeLessThan(10)
})
test('preserves a queued edit until it is accepted, then follows the newer cloud version', () => {
  let state=editTask(emptyState(),task('a'),'local')
  const remote={taskId:'a',revision:1,deleted:false,task:task('a',{title:'cloud v1'})}
  state=applySync(state,response({results:[{mutationId:'local',taskId:'a',status:'conflict',reason:'revision_changed',remote}],changes:[remote],cursor:1}))
  state=applySync(state,response({changes:[{...remote,revision:2,task:task('a',{title:'cloud v2'})}],cursor:2}))
  expect(state.tasks.a.task?.title).toBe('a')
  const pending = syncBatch(state)[0]
  state = applySync(state,response({results:[{mutationId:pending.mutationId,taskId:'a',status:'accepted',revision:3}],changes:[{...remote,revision:4,task:task('a',{title:'cloud v3'})}],cursor:4}))
  expect(state.tasks.a.task?.title).toBe('cloud v3')
})
test('active-task conflict queues the offline task without deleting its content', () => {
  let state=editTask(emptyState(),task('a',{inProgress:true,startedAt:'2026-11-14T01:00:00Z'}),'local')
  const remote={taskId:'a',revision:0,deleted:true,task:null}
  const activeTask={taskId:'b',revision:1,deleted:false,task:task('b',{inProgress:true,startedAt:'2026-11-14T01:00:00Z'})}
  state=applySync(state,response({results:[{mutationId:'local',taskId:'a',status:'conflict',reason:'another_task_in_progress',remote,activeTask}],changes:[activeTask],cursor:1}))
  expect(state.tasks.a.task).toMatchObject({title:'a',inProgress:true,startedAt:'2026-11-14T01:00:00Z'})
  expect(syncBatch(state)[0]).toMatchObject({taskId:'a',deleted:false,task:{title:'a',inProgress:true}})
  expect(state.tasks.b.task?.inProgress).toBe(true)
})

test('a large activity history is included as a single mutation instead of silently stalling',()=>{
 const activityLog=Array.from({length:300},(_,i)=>({id:`11111111-1111-4111-8111-${String(i).padStart(12,'0')}`,action:'paused' as const,at:'2026-11-14T01:00:00Z'}))
 const state=editTask(emptyState(),task('history',{activityLog}),'large')
 expect(syncBatch(state)).toHaveLength(1)
 expect(syncBatch(state)[0].task?.activityLog).toEqual(activityLog)
})

test('a cached rejection retries the last action including an intentional reopening', () => {
  const local = task('a', { title: 'reopened locally', inProgress: true, executionState: 'working' })
  const remote = { taskId: 'a', revision: 3, deleted: true, task: null }
  const state = editTask(emptyState(), local, 'local')
  state.conflicts.a = { mutationId: 'local', taskId: 'a', status: 'conflict', reason: 'revision_changed', remote }
  const next = applySync(state, response({ changes: [remote], cursor: 3 }))
  expect(next.conflicts).toEqual({})
  expect(syncBatch(next)[0]).toMatchObject({ baseRevision: 3, deleted: false, task: local })
})

test('applySync preserves local projectTag on legacy omitted change and clears it on explicit null', () => {
  let state = applySync(emptyState(), response({
    changes: [{ taskId: 'a', revision: 1, deleted: false, task: task('a', { projectTag: '  项目 A  ' }) }],
    cursor: 1,
  }))
  expect(state.tasks.a.task?.projectTag).toBe('项目 A')

  // Legacy remote change omits projectTag key -> local projectTag must be preserved
  const legacyRemote = task('a', { title: '旧端改标题' })
  expect('projectTag' in legacyRemote).toBe(false)
  state = applySync(state, response({
    changes: [{ taskId: 'a', revision: 2, deleted: false, task: legacyRemote }],
    cursor: 2,
  }))
  expect(state.tasks.a.task).toMatchObject({ title: '旧端改标题', projectTag: '项目 A' })

  // New remote change explicitly sends null -> local projectTag is cleared
  state = applySync(state, response({
    changes: [{ taskId: 'a', revision: 3, deleted: false, task: task('a', { title: '已清空项目', projectTag: null }) }],
    cursor: 3,
  }))
  expect(state.tasks.a.task?.projectTag).toBeNull()

  // Local explicit clear queues mutation with explicit null key
  state = editTask(state, task('a', { projectTag: '项目 B' }), 'tag')
  state = editTask(state, task('a', { projectTag: null }), 'clear')
  const queued = syncBatch(state)[0]
  expect('projectTag' in queued.task!).toBe(true)
  expect(queued.task?.projectTag).toBeNull()
})

import type { SpriteTask, SpriteMutation, SpriteChange, SpriteMutationResult, SpriteSyncResponse } from '@template/contracts'
import { activityId, normalizeProjectTag } from './task-tools'
type Conflict = Extract<SpriteMutationResult,{status:'conflict'}>
export interface SpriteState { cursor:number; tasks:Record<string,SpriteChange>; pending:Record<string,SpriteMutation>; conflicts:Record<string,Conflict> }
export const emptyState=():SpriteState=>({cursor:0,tasks:{},pending:{},conflicts:{}})
const copy=(state:SpriteState):SpriteState=>({...state,tasks:{...state.tasks},pending:{...state.pending},conflicts:{...state.conflicts}})
export function editTask(state:SpriteState,task:SpriteTask|null,mutationId:string,taskId=task?.id??''):SpriteState {
 if(!taskId)throw new Error('TASK_ID_REQUIRED')
 const next=copy(state),revision=state.tasks[taskId]?.revision??0
 next.tasks[taskId]={taskId,revision,deleted:!task,task}
 next.pending[taskId]={mutationId,taskId,baseRevision:state.pending[taskId]?.baseRevision??revision,deleted:!task,task}
 delete next.conflicts[taskId]
 return next
}
export function syncBatch(state:SpriteState):SpriteMutation[] {
 const batch:SpriteMutation[]=[]
 for(const mutation of Object.values(state.pending)) {
  if(batch.length>=50 || (batch.length>0 && JSON.stringify({cursor:state.cursor,mutations:[...batch,mutation]}).length>24000))break
  batch.push(mutation)
 }
 return batch
}
export function applySync(state:SpriteState,response:SpriteSyncResponse):SpriteState {
 const next=copy(state)
 for(const [id,conflict] of Object.entries(next.conflicts)) {
  const pending=next.pending[id]
  if(pending)next.pending[id]={...pending,mutationId:activityId(),baseRevision:conflict.remote.revision}
  delete next.conflicts[id]
 }
 for(const result of response.results) {
  const pending=next.pending[result.taskId]
  if(result.status==='accepted') {
   if(pending?.mutationId===result.mutationId)delete next.pending[result.taskId]
   else if(pending)next.pending[result.taskId]={...pending,baseRevision:result.revision}
   if(next.tasks[result.taskId])next.tasks[result.taskId]={...next.tasks[result.taskId],revision:result.revision}
  }else if(pending)next.pending[result.taskId]={...pending,mutationId:activityId(),baseRevision:result.remote.revision}
 }
 for(const change of response.changes) {
  if(next.pending[change.taskId]) {
   if(next.tasks[change.taskId])next.tasks[change.taskId]={...next.tasks[change.taskId],revision:change.revision}
  }else if(change.revision>=(next.tasks[change.taskId]?.revision??0)) {
   const existing=next.tasks[change.taskId]?.task
   if(!change.deleted && change.task) {
    const projectTag=change.task.projectTag===undefined?(existing?.projectTag??null):normalizeProjectTag(change.task.projectTag)
    next.tasks[change.taskId]={...change,task:{...change.task,projectTag}}
   } else next.tasks[change.taskId]=change
  }
 }
 next.cursor=response.cursor
 return next
}

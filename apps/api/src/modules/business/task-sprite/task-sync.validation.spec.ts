import { validateSyncRequest } from './task-sync.validation.js'
const event={id:'11111111-1111-4111-8111-111111111111',action:'paused',at:'2026-11-14T01:00:00Z'}
const request=(activityLog:unknown)=>({cursor:0,mutations:[{mutationId:'one',taskId:'a',baseRevision:0,deleted:false,task:{id:'a',title:'a',description:'',priority:'med',status:'todo',dueDate:null,dueTime:null,createdAt:event.at,updatedAt:event.at,startedAt:null,completedAt:null,inProgress:false,activityLog}}]})
it('preserves a valid activity log',()=>{expect(validateSyncRequest(request([event])).mutations[0].task).toMatchObject({activityLog:[event]})})
it.each([null,{},[{...event,id:'invalid'}],[{...event,action:'unknown'}],[{...event,at:'2026-11-14'}],[{...event,at:'2026-02-30T01:00:00Z'}],[{...event,extra:true}],[event,event],[{...event,action:['paused']}],[{...event,at:'2026-11-14T24:00:00Z'}]].map(value=>[value]))('rejects malformed activity log %#',(value)=>{expect(()=>validateSyncRequest(request(value))).toThrow()})

const projectRequest=(extra:Record<string,unknown>)=>({cursor:0,mutations:[{mutationId:'p1',taskId:'a',baseRevision:0,deleted:false,task:{id:'a',title:'a',description:'',priority:'med',status:'todo',dueDate:null,dueTime:null,createdAt:event.at,updatedAt:event.at,startedAt:null,completedAt:null,inProgress:false,...extra}}]})
it('normalizes projectTag while distinguishing omitted field from explicit clear',()=>{
  const omitted=validateSyncRequest(projectRequest({})).mutations[0].task!
  expect('projectTag' in omitted).toBe(false)
  expect(omitted.projectTag).toBeUndefined()
  expect(validateSyncRequest(projectRequest({projectTag:'  项目 A  '})).mutations[0].task?.projectTag).toBe('项目 A')
  expect(validateSyncRequest(projectRequest({projectTag:null})).mutations[0].task?.projectTag).toBeNull()
  expect(validateSyncRequest(projectRequest({projectTag:'   '})).mutations[0].task?.projectTag).toBeNull()
})
it.each([123,true,{},[],'项目\n换行','项目\r换行','项'.repeat(41)].map(value=>[value]))('rejects invalid projectTag %#',(value)=>{
  expect(()=>validateSyncRequest(projectRequest({projectTag:value}))).toThrow()
})

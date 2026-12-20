import { TaskBreakdownService } from './task-breakdown.service.js'
const draft={content:'完成同步联调',priority:'high',category:'work',dueDate:null,dueTime:null}
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers()})
it('does not send a request when the server key is absent',async()=>{
 vi.stubEnv('DEEPSEEK_API_KEY','');const service=new TaskBreakdownService();service.fetcher=vi.fn()
 await expect(service.create({content:'发布体验版',utcOffsetMinutes:-480})).rejects.toThrow('智能拆解尚未配置')
 expect(service.fetcher).not.toHaveBeenCalled()
})
it('returns editable validated drafts without writing tasks and rejects unsupported tags and deadlines',async()=>{
 vi.stubEnv('DEEPSEEK_API_KEY','test-key-not-a-real-secret');vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-14T06:00:00Z'))
 const service=new TaskBreakdownService()
 const response=(task:unknown)=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({tasks:[task]})}}]}),{status:200,headers:{'Content-Type':'application/json'}})
 service.fetcher=vi.fn(async()=>response(draft))
 expect(await service.create({content:'发布体验版',utcOffsetMinutes:-480})).toEqual({tasks:[draft]})
 service.fetcher=vi.fn(async()=>response({...draft,category:'finance'}))
 await expect(service.create({content:'发布体验版',utcOffsetMinutes:-480})).rejects.toThrow()
 service.fetcher=vi.fn(async()=>response({...draft,dueDate:'2026-11-14',dueTime:'12:00'}))
 await expect(service.create({content:'发布体验版',utcOffsetMinutes:-480})).rejects.toThrow()
 service.fetcher=vi.fn(async()=>response({...draft,dueDate:'2027-01-01',dueTime:'17:00'}))
 await expect(service.create({content:'发布体验版',utcOffsetMinutes:-480})).rejects.toThrow()
})
it('does not expose upstream response bodies or credentials on failure',async()=>{
 vi.stubEnv('DEEPSEEK_API_KEY','test-key-not-a-real-secret');const service=new TaskBreakdownService()
 service.fetcher=vi.fn(async()=>new Response('upstream private diagnostic',{status:401}))
 await expect(service.create({content:'发布体验版',utcOffsetMinutes:-480})).rejects.toThrow('智能拆解暂不可用')
})

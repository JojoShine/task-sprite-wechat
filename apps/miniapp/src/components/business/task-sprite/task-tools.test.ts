import { periodRange, taskStats, buildReport, splitDrafts, taskContent, transitionTask, elapsedSeconds, formatDuration, selectTasks, validCreatedRange, trendLabel, normalizeProjectTag, validateProjectTag, extractProjectTags } from './task-tools'
import type { SpriteTask } from '@template/contracts'
const task=(id:string,extra:Partial<SpriteTask>={}):SpriteTask=>({id,title:id,description:'',priority:'med',status:'todo',dueDate:null,dueTime:null,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-11-14T00:00:00Z',startedAt:null,completedAt:null,inProgress:false,...extra})
test('week starts Monday and completion time determines inclusion, not creation or the visible history limit',()=>{
 const range=periodRange('week',new Date(2026,10,14,15))
 expect(range).toEqual({start:'2026-11-09',end:'2026-11-15'})
 const tasks=Array.from({length:20},(_,i)=>task(String(i),{status:'completed',completedAt:'2026-11-14T10:00:00+08:00',startedAt:i===0?null:'2026-11-14T09:30:00+08:00'}))
 const stats=taskStats(tasks,range,'all')
 expect(stats.completed).toHaveLength(20);expect(stats.timed).toBe(19);expect(stats.seconds).toBe(19*1800)
 expect(buildReport(tasks,range,'all')).toContain('20.')
})
test('labels filter statistics without inventing labels for historical tasks; reversed clocks are excluded',()=>{
 const tasks=[task('work',{category:'work',status:'completed',completedAt:'2026-11-14T10:00:00+08:00',startedAt:'2026-11-14T10:30:00+08:00'}),task('life',{category:'life',status:'completed',completedAt:'2026-11-14T10:00:00+08:00'}),task('old',{status:'completed',completedAt:'2026-11-14T10:00:00+08:00'})]
 const stats=taskStats(tasks,{start:'2026-11-14',end:'2026-11-14'},'work')
 expect(stats.completed.map(t=>t.id)).toEqual(['work']);expect(stats.timed).toBe(0)
 expect(taskStats(tasks,{start:'2026-11-14',end:'2026-11-14'},'all').labels).toEqual({work:1,life:1,untagged:1})
})
test('basic splitting keeps editable full content and cannot silently produce more than 30 drafts',()=>{
 const drafts=splitDrafts('完成联调；检查离线保存、整理发布说明')
 expect(drafts.map(d=>d.content)).toEqual(['完成联调','检查离线保存','整理发布说明'])
 expect(drafts.every(d=>d.priority==='med'&&d.dueDate===null&&d.category===null)).toBe(true)
 expect(()=>splitDrafts(Array(31).fill('task').join('；'))).toThrow()
 expect(taskContent(task('title',{description:'title\n完整任务内容'}))).toBe('title\n完整任务内容')
})


test('activity ranges exclude pauses and preserve elapsed time when resuming and reopening',()=>{
 let value=task('history')
 value=transitionTask(value,'start','2026-11-14T01:00:00Z')
 const start=value.startedAt
 value={...value,inProgress:false,activityLog:[...value.activityLog!,{id:'11111111-1111-4111-8111-111111111111',action:'paused',at:'2026-11-14T01:10:00Z'}]}
 expect(elapsedSeconds(value,Date.parse('2026-11-14T02:00:00Z'))).toBe(600)
 value=transitionTask(value,'start','2026-11-14T02:00:00Z')
 value=transitionTask(value,'complete','2026-11-14T02:05:00Z')
 expect(value.startedAt).toBe(start)
 expect(value.activityLog!.map(event=>event.action)).toEqual(['started','paused','resumed','completed'])
 expect(elapsedSeconds(value)).toBe(900)
 expect(taskStats([value],{start:'2026-11-14',end:'2026-11-14'},'all').seconds).toBe(900)
 expect(buildReport([value],{start:'2026-11-14',end:'2026-11-14'},'all')).toContain('15分')
 value=transitionTask(value,'restore','2026-11-14T03:00:00Z')
 expect(value.startedAt).toBe(start)
 expect(elapsedSeconds(value,Date.parse('2026-11-14T04:00:00Z'))).toBe(900)
 expect(value.activityLog!.at(-1)?.action).toBe('reopened')
})
test('upgrading a legacy active task retains its elapsed interval',()=>{
 const value=transitionTask(task('legacy',{inProgress:true,startedAt:'2026-11-14T01:00:00Z'}),'complete','2026-11-14T01:10:00Z')
 expect(elapsedSeconds(value)).toBe(600)
 expect(value.activityLog!.map(event=>event.action)).toEqual(['started','completed'])
})

test('legacy completion metadata closes an existing activity interval',()=>{
 const value=task('legacy-completion',{status:'completed',startedAt:'2026-11-14T01:00:00Z',completedAt:'2026-11-14T01:10:00Z',activityLog:[{id:'11111111-1111-4111-8111-111111111111',action:'started',at:'2026-11-14T01:00:00Z'}]})
 expect(elapsedSeconds(value)).toBe(600)
})

test('reopening mixed-version completion closes its old log before clearing completedAt',()=>{
 const value=task('mixed',{status:'completed',startedAt:'2026-11-14T01:00:00Z',completedAt:'2026-11-14T01:10:00Z',activityLog:[{id:'11111111-1111-4111-8111-111111111111',action:'started',at:'2026-11-14T01:00:00Z'}]})
 const reopened=transitionTask(value,'restore','2026-11-14T03:00:00Z')
 expect(elapsedSeconds(reopened,Date.parse('2026-11-14T04:00:00Z'))).toBe(600)
})

test('all tasks includes complete history and keyword search reaches older completed records',()=>{
 const tasks=Array.from({length:42},(_,index)=>task(String(index),{title:index===40?'Apple 长期归档任务':`Task ${index}`,status:'completed',completedAt:new Date(2026,9,1+index).toISOString()}))
 expect(selectTasks(tasks,'all','',{start:'',end:''})).toHaveLength(42)
 expect(selectTasks(tasks,'completed','  apple  ',{start:'',end:''}).map(value=>value.id)).toEqual(['40'])
})
test('creation date filters use local creation days rather than deadlines or completion times',()=>{
 const tasks=[task('inside',{createdAt:new Date(2026,10,14,23,59).toISOString(),dueDate:'2026-12-01'}),task('outside',{createdAt:new Date(2026,10,15,0,1).toISOString(),dueDate:'2026-11-14'})]
 expect(selectTasks(tasks,'all','',{start:'2026-11-14',end:'2026-11-14'}).map(value=>value.id)).toEqual(['inside'])
 expect(selectTasks(tasks,'todo','',{start:'2026-11-15',end:''}).map(value=>value.id)).toEqual(['outside'])
 expect(selectTasks(tasks,'todo','',{start:'',end:'2026-11-14'}).map(value=>value.id)).toEqual(['inside'])
})
test('search includes task descriptions and combines with status and date filters',()=>{
 const tasks=[task('match',{description:'完成月度汇报',createdAt:new Date(2026,10,14).toISOString()}),task('completed',{description:'月度汇报',status:'completed',createdAt:new Date(2026,10,14).toISOString()})]
 expect(selectTasks(tasks,'todo','汇报',{start:'2026-11-14',end:'2026-11-14'}).map(value=>value.id)).toEqual(['match'])
 expect(validCreatedRange({start:'2026-02-30',end:''})).toBe(false)
 expect(validCreatedRange({start:'2026-11-15',end:'2026-11-14'})).toBe(false)
 expect(validCreatedRange({start:'',end:''})).toBe(true)
})
test('monthly trend keeps every day but uses compact unbroken axis labels',()=>{
 const result=taskStats([],{start:'2026-11-01',end:'2026-11-30'},'all')
 expect(result.trend).toHaveLength(30)
 expect(trendLabel(result.trend[0].key,'month',result.monthly)).toBe('1日')
 expect(trendLabel(result.trend[29].key,'month',result.monthly)).toBe('30日')
 expect(trendLabel('2026-11','custom',true)).toBe('26.11')
})

test('a 31-day month keeps daily buckets across a daylight-saving rollback',()=>{
 const stats=taskStats([],{start:'2026-10-01',end:'2026-10-31'},'all')
 expect(stats.monthly).toBe(false)
 expect(stats.trend).toHaveLength(31)
 expect(stats.trend[30].key).toBe('2026-10-31')
})

test('period report uses concise journal sections while retaining every task and the full date range',()=>{
 const tasks=[task('已完成事项',{status:'completed',completedAt:'2026-11-14T01:00:00Z'}),task('正在处理',{inProgress:true}),task('后续事项')]
 const text=buildReport(tasks,{start:'2026-11-09',end:'2026-11-15'},'all','week')
 expect(text).toContain('本周任务汇报')
 expect(text).toContain('2026-11-09—2026-11-15')
 expect(text).toContain('一、本周完成\n1. 已完成事项')
 expect(text).toContain('二、正在推进\n正在处理')
 expect(text).toContain('三、后续计划\n1. 后续事项')
})

test('copied reports keep both the weekday wording and the exact scheduled date',()=>{
 const report=buildReport([task('准备方案',{dueDate:'2026-11-17',dueTime:'17:00'})],{start:'2026-11-09',end:'2026-11-15'},'all','week')
 expect(report).toContain('2026-11-17')
 expect(report).toMatch(/准备方案（[^）]*下午 · 2026-11-17）/)
})

test.each([
 ['2026-11-14T08:00:00+08:00','2026-11-14T18:30:00+08:00',450],
 ['2026-11-14T11:50:00+08:00','2026-11-14T14:10:00+08:00',20],
 ['2026-11-14T18:00:00+08:00','2026-11-15T08:30:00+08:00',0],
 ['2026-11-14T17:50:00+08:00','2026-11-15T08:40:00+08:00',20],
])('working-hours timing %s to %s', (startedAt,completedAt,minutes)=>{
 const value=task('window',{startedAt,completedAt,status:'completed'})
 expect(elapsedSeconds(value)).toBe(minutes*60)
 expect(formatDuration(elapsedSeconds(value))).not.toContain('秒')
 expect(taskStats([value],{start:'2026-11-14',end:'2026-11-15'},'all').seconds).toBe(minutes*60)
})
test('subminute activity accumulates before display rounding and raw history is preserved',()=>{
 let value=transitionTask(task('fraction'),'start','2026-11-14T09:00:00.100+08:00')
 value=transitionTask(value,'pause','2026-11-14T09:00:29.700+08:00')
 value=transitionTask(value,'start','2026-11-14T09:02:00.150+08:00')
 value=transitionTask(value,'complete','2026-11-14T09:02:30.650+08:00')
 const raw=JSON.stringify(value)
 expect(formatDuration(elapsedSeconds(value))).toBe('1分')
 expect(JSON.stringify(value)).toBe(raw)
 expect(formatDuration(59)).toBe('0分')
 expect(formatDuration(450*60)).toBe('7小时30分')
 expect(buildReport([value],{start:'2026-11-14',end:'2026-11-14'},'all')).toContain('用时：1分')
})
test('pausing at lunch and reopening completed work preserves only active working time',()=>{
 let value=transitionTask(task('lunch'),'start','2026-11-14T11:50:00+08:00')
 value=transitionTask(value,'pause','2026-11-14T12:10:00+08:00')
 value=transitionTask(value,'start','2026-11-14T13:50:00+08:00')
 value=transitionTask(value,'complete','2026-11-14T14:10:00+08:00')
 value=transitionTask(value,'restore','2026-11-14T17:00:00+08:00')
 expect(elapsedSeconds(value,Date.parse('2026-11-14T18:00:00+08:00'))).toBe(1200)
})
test('rollback and malformed legacy clocks cannot invent duration',()=>{
 expect(elapsedSeconds(task('rollback',{startedAt:'2026-11-14T10:00:00+08:00',completedAt:'2026-11-14T09:00:00+08:00'}))).toBe(0)
 expect(elapsedSeconds(task('bad',{startedAt:'invalid',completedAt:'2026-11-14T09:00:00+08:00'}))).toBe(0)
})

test('statistics recover log-only starts and aggregate fractional seconds across tasks',()=>{
 const tasks=[0,1].map(i=>task(String(i),{status:'completed',completedAt:'2026-11-14T09:00:30.200+08:00',activityLog:[
  {id:'start',action:'started',at:'2026-11-14T09:00:00.100+08:00'},
  {id:'complete',action:'completed',at:'2026-11-14T09:00:30.200+08:00'},
 ]}))
 const range={start:'2026-11-14',end:'2026-11-14'}
 expect(taskStats(tasks,range,'all').timed).toBe(2)
 expect(formatDuration(taskStats(tasks,range,'all').seconds)).toBe('1分')
 expect(buildReport(tasks,range,'all')).toContain('用时：1分')
})

test.each([
 ['08:30:00','12:00:00','08:30:00','18:00:00',450],
 ['09:00:00','10:00:00','09:30:00','10:30:00',90],
 ['09:00:00','10:00:00','09:15:00','09:45:00',60],
])('rollback activity unions %s–%s and %s–%s',(first,pause,resume,end,minutes)=>{
 const at=(time:string)=>`2026-11-14T${time}+08:00`
 const value=task('rollback-overlap',{startedAt:at(first),completedAt:at(end),status:'completed',activityLog:[
  {id:'a',action:'started',at:at(first)},
  {id:'b',action:'paused',at:at(pause)},
  {id:'c',action:'resumed',at:at(resume)},
  {id:'d',action:'completed',at:at(end)},
 ]})
 const raw=JSON.stringify(value)
 expect(elapsedSeconds(value)).toBe(minutes*60)
 expect(taskStats([value],{start:'2026-11-14',end:'2026-11-14'},'all').seconds).toBe(minutes*60)
 expect(JSON.stringify(value)).toBe(raw)
})

 test('waiting remains in progress but stops effort timing and can resume',()=>{
 const task={id:'parallel',title:'parallel',description:'',priority:'med' as const,status:'todo' as const,dueDate:null,dueTime:null,createdAt:'2026-11-14T01:00:00Z',updatedAt:'2026-11-14T01:00:00Z',startedAt:null,completedAt:null,inProgress:false}
 const active=transitionTask(task,'start','2026-11-14T01:00:00Z')
 const waiting=transitionTask(active,'wait' as never,'2026-11-14T01:10:00Z')
 expect(waiting).toMatchObject({inProgress:true,executionState:'waiting'})
 expect(waiting.activityLog?.at(-1)?.action).toBe('paused')
 expect(transitionTask(waiting,'start','2026-11-14T02:00:00Z')).toMatchObject({inProgress:true,executionState:'working'})
 })

test('normalizes, validates, and extracts deduplicated reusable project tags',()=>{
  expect(normalizeProjectTag('  项目 A  ')).toBe('项目 A')
  expect(normalizeProjectTag('   ')).toBeNull()
  expect(normalizeProjectTag(null)).toBeNull()
  expect(validateProjectTag('  项目 A  ')).toBe('项目 A')
  expect(validateProjectTag('')).toBeNull()
  expect(()=>validateProjectTag('项目\nA')).toThrow()
  expect(()=>validateProjectTag('项'.repeat(41))).toThrow()
  const extracted=extractProjectTags([
    task('1',{projectTag:'  项目 A  ',updatedAt:'2026-11-14T10:00:00Z'}),
    task('2',{projectTag:'项目 B',updatedAt:'2026-11-14T12:00:00Z'}),
    task('3',{projectTag:'项目 A',updatedAt:'2026-11-14T08:00:00Z'}),
    task('4',{projectTag:null,updatedAt:'2026-11-14T15:00:00Z'}),
  ])
  expect(extracted).toEqual(['项目 B','项目 A'])
})

test.each([
  ['week' as const,{start:'2026-11-09',end:'2026-11-15'},'本周'],
  ['month' as const,{start:'2026-11-01',end:'2026-11-30'},'本月'],
])('period %s report filters completed, in-progress, planned, and copy text consistently by project and restores all projects', (period, range, headingPrefix)=>{
  const tasks=[
    task('a-done',{title:'A 已完成',category:'work',projectTag:'项目 A',status:'completed',completedAt:'2026-11-14T10:00:00+08:00',startedAt:'2026-11-14T09:00:00+08:00'}),
    task('a-active',{title:'A 正在推进',category:'work',projectTag:'项目 A',inProgress:true}),
    task('a-plan',{title:'A 后续计划',category:'work',projectTag:'项目 A',dueDate:'2026-11-20',dueTime:'17:00'}),
    task('b-done',{title:'B 已完成',category:'work',projectTag:'项目 B',status:'completed',completedAt:'2026-11-14T11:00:00+08:00',startedAt:'2026-11-14T10:30:00+08:00'}),
    task('b-active',{title:'B 正在推进',category:'work',projectTag:'项目 B',inProgress:true}),
    task('b-plan',{title:'B 后续计划',category:'work',projectTag:'项目 B'}),
    task('u-done',{title:'未标记已完成',category:'life',projectTag:null,status:'completed',completedAt:'2026-11-14T12:00:00+08:00'}),
    task('u-active',{title:'未标记推进中',inProgress:true}),
    task('u-plan',{title:'未标记后续计划'}),
  ]

  // Filtered to 项目 A: only A items appear; B and untagged are strictly excluded
  const statsA=taskStats(tasks,range,'all','项目 A')
  expect(statsA.completed.map(item=>item.id)).toEqual(['a-done'])
  expect(statsA.seconds).toBe(3600)
  const reportA=buildReport(tasks,range,'all',period,'项目 A')
  expect(reportA).toContain(`${headingPrefix}任务汇报`)
  expect(reportA).toContain('项目：项目 A')
  expect(reportA).toContain('A 已完成')
  expect(reportA).toContain('A 正在推进')
  expect(reportA).toContain('A 后续计划')
  expect(reportA).not.toContain('B 已完成')
  expect(reportA).not.toContain('B 正在推进')
  expect(reportA).not.toContain('B 后续计划')
  expect(reportA).not.toContain('未标记已完成')
  expect(reportA).not.toContain('未标记推进中')
  expect(reportA).not.toContain('未标记后续计划')

  // Filtered to 无项目 (null): only untagged tasks appear
  const statsNone=taskStats(tasks,range,'all',null)
  expect(statsNone.completed.map(item=>item.id)).toEqual(['u-done'])
  const reportNone=buildReport(tasks,range,'all',period,null)
  expect(reportNone).toContain('项目：无项目')
  expect(reportNone).toContain('未标记已完成')
  expect(reportNone).toContain('未标记推进中')
  expect(reportNone).toContain('未标记后续计划')
  expect(reportNone).not.toContain('A 已完成')
  expect(reportNone).not.toContain('B 已完成')

  // Default / 全部项目 (undefined): completely restores original scope without a 项目 header line
  const statsAll=taskStats(tasks,range,'all',undefined)
  expect(statsAll.completed.map(item=>item.id)).toEqual(['a-done','b-done','u-done'])
  const reportAll=buildReport(tasks,range,'all',period,undefined)
  expect(reportAll).toBe(buildReport(tasks,range,'all',period))
  expect(reportAll).not.toContain('项目：')
  expect(reportAll).toContain('A 已完成')
  expect(reportAll).toContain('B 已完成')
  expect(reportAll).toContain('未标记已完成')
  expect(reportAll).toContain('A 正在推进')
  expect(reportAll).toContain('B 正在推进')
  expect(reportAll).toContain('未标记推进中')
  expect(reportAll).toContain('A 后续计划')
  expect(reportAll).toContain('B 后续计划')
  expect(reportAll).toContain('未标记后续计划')
})

import type { SpriteTask, SpriteTaskActivity } from '@template/contracts'
import { localDay } from './localDay'
import { deadlineLabel } from './deadlines'
export type Category = 'work' | 'life'
export type LabelFilter = 'all' | Category
export type ProjectFilter = string | null | undefined
export type Period = 'day' | 'week' | 'month' | 'custom'
export const PROJECT_TAG_MAX_LENGTH = 40
export interface DateRange { start: string; end: string }
export interface TaskRecord {
  id: string; title: string; description?: string; priority: 'high'|'med'|'low'; status: 'todo'|'completed';
  category?: Category|null; projectTag?: string|null; dueDate: string|null; dueTime?: string|null; createdAt: string; updatedAt: string;
  startedAt?: string|null; completedAt: string|null; inProgress?: boolean; executionState?: 'idle'|'working'|'waiting'; activityLog?: SpriteTaskActivity[]
}
export interface TaskDraft { content: string; priority: 'high'|'med'|'low'; category: Category|null; projectTag?: string|null; dueDate: string|null; dueTime: '12:00'|'17:00'|null }
export const categoryLabel = (value?: Category|null) => value === 'work' ? '工作' : value === 'life' ? '生活' : '未标记'
export function normalizeProjectTag(value?: string | null): string | null {
  const trimmed = (value ?? '').trim()
  return trimmed || null
}
export function validateProjectTag(value?: string | null): string | null {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return null
  if (/[\r\n]/.test(trimmed)) throw new Error('项目名称不能包含换行')
  if ([...trimmed].length > PROJECT_TAG_MAX_LENGTH) throw new Error(`项目名称最多 ${PROJECT_TAG_MAX_LENGTH} 个字`)
  return trimmed
}
export function extractProjectTags(tasks: ReadonlyArray<Pick<TaskRecord, 'projectTag' | 'updatedAt'>>): string[] {
  const latest = new Map<string, string>()
  for (const task of tasks) {
    const tag = normalizeProjectTag(task.projectTag)
    if (!tag) continue
    const prev = latest.get(tag)
    if (!prev || task.updatedAt > prev) latest.set(tag, task.updatedAt)
  }
  return Array.from(latest.entries())
    .sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0], 'zh-CN'))
    .map(([tag]) => tag)
}
export const projectFilterLabel = (project?: string | null): string =>
  project === undefined ? '全部项目' : project === null ? '无项目' : project
export function matchesTaskFilters(
  task: Pick<TaskRecord, 'category' | 'projectTag'>,
  label: LabelFilter,
  project?: string | null,
): boolean {
  if (label !== 'all' && task.category !== label) return false
  if (project === undefined) return true
  const normalized = normalizeProjectTag(task.projectTag)
  if (project === null) return normalized === null
  return normalized === normalizeProjectTag(project)
}
export function taskContent(task: Pick<TaskRecord,'title'|'description'>): string {
  return !task.description ? task.title : task.description.startsWith(task.title) ? task.description : `${task.title}\n\n${task.description}`
}
export function contentFields(content: string): {title:string;description:string} {
  const value=content.trim()
  if (!value || [...value].length>10000) throw new Error('任务内容需要 1–10000 个字')
  const title=[...value.split(/\r?\n/)[0]].slice(0,200).join('')
  return {title,description:value===title?'':value}
}
export function splitDrafts(input: string): TaskDraft[] {
  if ([...input].length>10000) throw new Error('内容过长，请分批处理')
  const parts=input.split(/[\r\n；;、]+/).map(value=>value.trim().replace(/^(?:\d+[.)、]|[-•])\s*/, '')).filter(Boolean)
  if (!parts.length) throw new Error('请先写下要做的事')
  if (parts.length>30) throw new Error('每次最多拆分30项，请分批处理')
  return parts.map(content=>({content,priority:'med',category:null,projectTag:null,dueDate:null,dueTime:null}))
}
export function validRange(range:DateRange): boolean {
  const valid=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(new Date(value+'T12:00:00').getTime())&&localDay(new Date(value+'T12:00:00'))===value
  return valid(range.start)&&valid(range.end)&&range.start<=range.end
}
export function periodRange(period:Period,now=new Date()):DateRange {
  const start=new Date(now.getFullYear(),now.getMonth(),now.getDate(),12),end=new Date(start)
  if(period==='week'){start.setDate(start.getDate()-(start.getDay()+6)%7);end.setTime(start.getTime());end.setDate(end.getDate()+6)}
  if(period==='month'){start.setDate(1);end.setMonth(end.getMonth()+1,0)}
  return {start:localDay(start),end:localDay(end)}
}
export function formatDuration(seconds:number):string {
  const value=Math.max(0,Math.floor(seconds/60));const hours=Math.floor(value/60),minutes=value%60
  return `${hours?hours+'小时':''}${minutes || !hours ? minutes+'分':''}`
}
export const activityId = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
  const value = Math.floor(Math.random() * 16)
  return (character === 'x' ? value : (value & 3) | 8).toString(16)
})
export function transitionTask(task: SpriteTask, action: 'start'|'complete'|'restore'|'pause'|'wait', now: string): SpriteTask {
  const activityLog = [...(task.activityLog || [])]
  if (!activityLog.length && task.startedAt) {
    activityLog.push({id:activityId(),action:'started',at:task.startedAt})
    if (task.completedAt) activityLog.push({id:activityId(),action:'completed',at:task.completedAt})
    else if (!task.inProgress) activityLog.push({id:activityId(),action:'paused',at:task.updatedAt})
  }
  const last = activityLog[activityLog.length-1]?.action
  if (task.completedAt && (last==='started'||last==='resumed')) activityLog.push({id:activityId(),action:'completed',at:task.completedAt})
  activityLog.push({id:activityId(),action:action==='start' ? task.startedAt ? 'resumed' : 'started' : action==='complete' ? 'completed' : (action==='pause'||action==='wait') ? 'paused' : 'reopened',at:now})
  return {...task,updatedAt:now,inProgress:action==='start'||action==='wait',executionState:action==='start'?'working':action==='wait'?'waiting':'idle',status:action==='complete'?'completed':'todo',startedAt:action==='start'?task.startedAt||now:task.startedAt,completedAt:action==='complete'?now:null,activityLog}
}
// Fixed UTC+8 calendar days: 08:30–12:00 and 14:00–18:00, including weekends.
function workingMilliseconds(start: number, end: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0
  const day = 86400000, offset = 8 * 3600000
  let total = 0
  for (let midnight = Math.floor((start + offset) / day) * day - offset; midnight < end; midnight += day) {
    for (const [from, to] of [[510, 720], [840, 1080]]) {
      total += Math.max(0, Math.min(end, midnight + to * 60000) - Math.max(start, midnight + from * 60000))
    }
  }
  return total
}

function activeMilliseconds(intervals: Array<[number, number]>): number {
  const merged: Array<[number, number]> = []
  for (const [start, end] of intervals.filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start).sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1)
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end)
    else merged.push([start, end])
  }
  return merged.reduce((total, [start, end]) => total + workingMilliseconds(start, end), 0)
}

export function elapsedSeconds(task: TaskRecord, now = Date.now()): number {
  const end = task.completedAt ? Date.parse(task.completedAt) : now
  if (!task.activityLog?.length) {
    if (!task.startedAt) return 0
    const stop = (task.inProgress && task.executionState!=='waiting') || task.completedAt ? end : Date.parse(task.updatedAt)
    return workingMilliseconds(Date.parse(task.startedAt),stop)/1000
  }
  let start: number|null = null
  const intervals: Array<[number,number]> = []
  for (const event of task.activityLog) {
    const at = Date.parse(event.at)
    if (!Number.isFinite(at)) continue
    if (event.action==='started'||event.action==='resumed') { if(start===null) start=at }
    else if (start!==null && ['paused','completed','reopened'].includes(event.action)) { intervals.push([start,at]);start=null }
  }
  if(start!==null && ((task.inProgress && task.executionState!=='waiting') || task.completedAt)) intervals.push([start,end])
  return activeMilliseconds(intervals)/1000
}
export type TaskView = 'all' | 'todo' | 'progress' | 'completed'
export function validCreatedRange(range: DateRange): boolean {
  return (!range.start || validRange({start:range.start,end:range.start})) && (!range.end || validRange({start:range.end,end:range.end})) && (!range.start || !range.end || range.start<=range.end)
}
export function selectTasks<T extends TaskRecord>(tasks:T[],view:TaskView,keyword:string,created:DateRange):T[] {
  const query=keyword.trim().toLowerCase()
  return tasks.filter(task=>{
    if(view==='progress' ? task.status!=='todo'||!task.inProgress : view!=='all'&&task.status!==view)return false
    if(query&&!taskContent(task).toLowerCase().includes(query)&&!(task.projectTag||'').toLowerCase().includes(query))return false
    const day=localDay(new Date(task.createdAt))
    return (!created.start||day>=created.start)&&(!created.end||day<=created.end)
  }).sort((a,b)=>{
    if(a.status==='completed'&&b.status==='completed')return (b.completedAt||'').localeCompare(a.completedAt||'')||b.createdAt.localeCompare(a.createdAt)
    return Number(a.status==='completed')-Number(b.status==='completed')||Number(!!b.inProgress)-Number(!!a.inProgress)||(a.dueDate||'9999').localeCompare(b.dueDate||'9999')||a.createdAt.localeCompare(b.createdAt)
  })
}
export function trendLabel(key:string,period:Period,monthly:boolean):string {
  if(monthly)return key.slice(2).replace('-','.')
  if(period==='week')return ['周日','周一','周二','周三','周四','周五','周六'][new Date(key+'T12:00:00').getDay()]
  return `${Number(key.slice(8))}日`
}
export function taskStats<T extends TaskRecord>(tasks:T[],range:DateRange,label:LabelFilter,project?:string|null) {
  if(!validRange(range))throw new Error('请选择有效的起止日期')
  const start=new Date(range.start+'T00:00:00'),end=new Date(range.end+'T00:00:00');end.setDate(end.getDate()+1)
  const filtered=tasks.filter(task=>matchesTaskFilters(task,label,project))
  const completed=filtered.filter(task=>task.status==='completed'&&!!task.completedAt&&Date.parse(task.completedAt)>=start.getTime()&&Date.parse(task.completedAt)<end.getTime()).sort((a,b)=>(a.completedAt||'').localeCompare(b.completedAt||'')||a.id.localeCompare(b.id))
  let seconds=0,timed=0
  const priorities={high:0,med:0,low:0},labels={work:0,life:0,untagged:0}
  for(const task of completed){
    priorities[task.priority]++;labels[task.category||'untagged']++
    const loggedStart=task.activityLog?.some(event=>(event.action==='started'||event.action==='resumed')&&Number.isFinite(Date.parse(event.at)))
    const legacyElapsed=task.startedAt ? Date.parse(task.completedAt!)-Date.parse(task.startedAt) : NaN
    if(loggedStart || (!task.activityLog?.length && Number.isFinite(legacyElapsed)&&legacyElapsed>=0)){seconds+=elapsedSeconds(task);timed++}
  }
  const monthly=(Date.parse(range.end+'T00:00:00Z')-Date.parse(range.start+'T00:00:00Z'))/86400000+1>31
  const counts=new Map<string,number>()
  for(const task of completed){const day=localDay(new Date(task.completedAt!));const key=monthly?day.slice(0,7):day;counts.set(key,(counts.get(key)||0)+1)}
  const trend:Array<{key:string;count:number}>=[]
  const cursor=new Date(start);if(monthly)cursor.setDate(1)
  for(let i=0;cursor<end&&i<3660;i++){const key=monthly?localDay(cursor).slice(0,7):localDay(cursor);trend.push({key,count:counts.get(key)||0});if(monthly)cursor.setMonth(cursor.getMonth()+1);else cursor.setDate(cursor.getDate()+1)}
  return {completed,seconds,timed,average:timed?Math.floor(seconds/timed):0,priorities,labels,trend,monthly}
}
export function buildReport<T extends TaskRecord>(tasks:T[],range:DateRange,label:LabelFilter,period?:Period,project?:string|null):string {
  const stats=taskStats(tasks,range,label,project),filtered=tasks.filter(task=>matchesTaskFilters(task,label,project))
  const active=filtered.filter(task=>task.status==='todo'&&task.inProgress)
  const planned=filtered.filter(task=>task.status==='todo'&&!task.inProgress).sort((a,b)=>(a.dueDate||'9999').localeCompare(b.dueDate||'9999')||a.createdAt.localeCompare(b.createdAt))
  const lines=(items:T[],planned=false)=>items.length?items.map((task,i)=>`${i+1}. ${taskContent(task)}${planned&&task.dueDate?'（'+deadlineLabel(task.dueDate,task.dueTime||null)+' · '+task.dueDate+'）':''}`).join('\n'):'暂无'
  const title=period?`${({day:'今日',week:'本周',month:'本月',custom:'周期'})[period]}${label==='life'?'生活':label==='work'?'工作':'任务'}汇报`:'工作与生活汇报'
  const projectLine=project===undefined?'':'\n项目：'+projectFilterLabel(project)
  if(period)return `${title}\n周期：${range.start}—${range.end}${label==='all'?'':'\n标签：'+categoryLabel(label)}${projectLine}\n\n一、${({day:'今日',week:'本周',month:'本月',custom:'本期'})[period]}完成\n${lines(stats.completed)}\n\n二、正在推进\n${active.length?active.map(task=>taskContent(task)).join('\n'):'暂无'}\n\n三、后续计划\n${lines(planned,true)}`
  return `${title}\n周期：${range.start}—${range.end}${label==='all'?'':'\n标签：'+categoryLabel(label)}${projectLine}\n\n一、本期完成（${stats.completed.length}项）\n${lines(stats.completed)}\n\n完成任务用时：${formatDuration(stats.seconds)}（${stats.timed}项有完整时间记录）\n\n二、当前正在推进\n${lines(active)}\n\n三、后续计划（当前待办）\n${lines(planned,true)}`
}

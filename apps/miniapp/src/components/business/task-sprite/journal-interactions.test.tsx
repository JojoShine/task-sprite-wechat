import type { ReactElement, ReactNode } from 'react'
import Taro from '@tarojs/taro'
import TaskList from '../../../pages/business/task-list'
import { Insights } from './insights'
import { SharePreview } from './report-sharing'
import { apiRequest } from '../../../core/api/client'
jest.mock('../../../core/api/client',()=>({apiRequest:jest.fn()}))
import { DraftFields } from './components'
import { saveTask } from './runtime'
import { selectTasks, type TaskDraft } from './task-tools'
let mockStates:any[]=[]
let mockCursor=0
let mockTasks:Record<string,any>={}
jest.mock('react',()=>({...jest.requireActual('react'),useRef:(current:unknown)=>({current}),useEffect:()=>undefined,useState:(initial:any)=>{
 const index=mockCursor++
 if(!(index in mockStates))mockStates[index]=typeof initial==='function'?initial():initial
 return [mockStates[index],(next:any)=>{mockStates[index]=typeof next==='function'?next(mockStates[index]):next}]
}}))
jest.mock('@tarojs/taro',()=>({__esModule:true,default:{showModal:jest.fn(),showToast:jest.fn(),navigateTo:jest.fn(),redirectTo:jest.fn(),setClipboardData:jest.fn(async()=>({}))},useDidShow:()=>{},useDidHide:()=>{},useRouter:()=>({params:{period:'week'}})}))
jest.mock('@tarojs/components',()=>({Button:'button',Input:'input',Switch:'toggle',Textarea:'textarea',Text:'span',View:'div',Picker:'picker',ScrollView:'scroll'}))
jest.mock('./runtime',()=>({useSprite:()=>({account:'workspace',authenticated:true,canSync:true,license:{},state:{tasks:mockTasks,conflicts:{}},status:'已同步'}),getWorkspaceVersion:()=>1,getTask:(id:string)=>mockTasks[id]?.task,saveTask:jest.fn(),removeTask:jest.fn(),taskStatus:(task:any)=>task.inProgress?'正在做':task.status==='completed'?'已完成':'接下来',timing:()=> '已用时 5分',connect:jest.fn(),synchronize:jest.fn(),signOut:jest.fn(),chooseVersion:jest.fn()}))
jest.mock('./visuals',()=>({Icon:'icon',Mascot:'mascot'}))
jest.mock('./journal-header',()=>({JournalHeader:'header',TaskPaperArt:'art'}))
jest.mock('./navigation-bar',()=>({TaskNavigation:'navigation'}))
jest.mock('./style.css',()=>({}))
jest.mock('./journal.css',()=>({}))
function nodes(node:ReactNode,match:(node:ReactElement)=>boolean):ReactElement[]{
 if(Array.isArray(node))return node.flatMap(child=>nodes(child,match))
 if(!node||typeof node!=='object'||!('props'in node))return []
 const element=node as ReactElement
 return [...(match(element)?[element]:[]),...nodes(element.props.children,match)]
}
const byClass=(tree:ReactNode,name:string)=>nodes(tree,node=>(node.props.className||'').split(' ').includes(name))
const renderHome=()=>{mockCursor=0;return TaskList()}
const renderReport=()=>{mockCursor=0;return Insights({mode:'reports'})}
const cardIds=(tree:ReactNode)=>byClass(tree,'sprite-task').map(node=>JSON.stringify(node))
beforeEach(()=>{
 jest.clearAllMocks();mockStates=[];mockCursor=0
 mockTasks=Object.fromEntries(Array.from({length:45},(_,index)=>{
   const createdAt=new Date(2026,10,1+Math.floor(index/3),12).toISOString()
   const task={id:`task-${index}`,title:index===44?'archive needle':'任务'+index,description:'',priority:'med',status:index<12?'todo':'completed',inProgress:false,createdAt,updatedAt:createdAt,startedAt:null,completedAt:index<12?null:createdAt,dueDate:null,dueTime:null,activityLog:[]}
   return [task.id,{task,deleted:false}]
 }))
})
test('load more and keyword filtering reach old completed records, clearing returns the first page',()=>{
 let tree=renderHome();expect(cardIds(tree)).toHaveLength(20)
 byClass(tree,'sprite-load-more')[0].props.onClick()
 tree=renderHome();expect(cardIds(tree)).toHaveLength(40)
 byClass(tree,'sprite-search-input')[0].props.onInput({detail:{value:'needle'}})
 tree=renderHome();expect(cardIds(tree)).toHaveLength(1);expect(cardIds(tree)[0]).toContain('archive needle')
 byClass(tree,'sprite-search-clear')[0].props.onClick()
 expect(cardIds(renderHome())).toHaveLength(20)
})
test('status and creation dates combine, applying and resetting filters updates the real result set',()=>{
 let tree=renderHome()
 byClass(tree,'sprite-task-tab')[1].props.onClick()
 tree=renderHome();expect(cardIds(tree)).toHaveLength(12)
 byClass(tree,'sprite-date-filter')[0].props.onClick()
 tree=renderHome()
 const rangeSheet=nodes(tree,node=>node.props.allowClear===true)[0]
 rangeSheet.props.onApply({start:'2026-11-02',end:'2026-11-03'})
 tree=renderHome();expect(cardIds(tree)).toHaveLength(6)
 const expected=selectTasks(Object.values(mockTasks).map(row=>row.task),'todo','',{start:'2026-11-02',end:'2026-11-03'})
 expected.forEach(task=>expect(JSON.stringify(tree)).toContain(task.title))
 const reset=nodes(tree,node=>node.type==='button'&&node.props.children==='重置')[0]
 reset.props.onClick();expect(cardIds(renderHome())).toHaveLength(12)
})
test('pausing an active task keeps its history while other tasks can start',()=>{
 const task=mockTasks['task-0'].task
 Object.assign(task,{inProgress:true,startedAt:'2026-11-14T01:00:00Z',activityLog:[{id:'existing',action:'started',at:'2026-11-14T01:00:00Z'}]})
 const tree=renderHome()
 expect(byClass(tree,'sprite-start-button').every(node=>!node.props.disabled)).toBe(true)
 byClass(tree,'journal-pause-button')[0].props.onClick()
 const saved=jest.mocked(saveTask).mock.calls[0][0]
 expect(saved.status).toBe('todo');expect(saved.inProgress).toBe(false)
 expect(saved.startedAt).toBe(task.startedAt)
 expect(saved.activityLog?.map(event=>event.action)).toEqual(['started','paused'])
})
test('report edits survive completing and reopening the editor, and copying uses edited content',()=>{
 let tree=renderReport();byClass(tree,'sprite-report-edit')[0].props.onClick()
 tree=renderReport();byClass(tree,'sprite-report-input')[0].props.onInput({detail:{value:'我的周报\n1. 保留完整内容'}})
 tree=renderReport();expect(byClass(tree,'sprite-report-input')[0].props.onBlur).toBeUndefined();byClass(tree,'sprite-report-edit')[0].props.onClick()
 tree=renderReport();expect(JSON.stringify(tree)).toContain('我的周报')
 byClass(tree,'sprite-report-edit')[0].props.onClick()
 tree=renderReport();expect(byClass(tree,'sprite-report-input')[0].props.value).toBe('我的周报\n1. 保留完整内容')
 byClass(tree,'journal-copy-report')[0].props.onClick()
 expect(Taro.setClipboardData).toHaveBeenCalledWith({data:'我的周报\n1. 保留完整内容'})
})

test('report project filter switches between all projects and project A consistently across summary, preview, and clipboard copy',async()=>{
 const completedAt=new Date().toISOString()
 mockTasks={
  aDone:{deleted:false,task:{id:'aDone',title:'A完成项',description:'',category:'work',projectTag:'项目 A',priority:'high',status:'completed',inProgress:false,createdAt:completedAt,updatedAt:completedAt,startedAt:null,completedAt,dueDate:null,dueTime:null,activityLog:[]}},
  aActive:{deleted:false,task:{id:'aActive',title:'A推进项',description:'',category:'work',projectTag:'项目 A',priority:'med',status:'todo',inProgress:true,createdAt:completedAt,updatedAt:completedAt,startedAt:completedAt,completedAt:null,dueDate:null,dueTime:null,activityLog:[]}},
  aPlan:{deleted:false,task:{id:'aPlan',title:'A计划项',description:'',category:'work',projectTag:'项目 A',priority:'low',status:'todo',inProgress:false,createdAt:completedAt,updatedAt:completedAt,startedAt:null,completedAt:null,dueDate:null,dueTime:null,activityLog:[]}},
  bDone:{deleted:false,task:{id:'bDone',title:'B完成项',description:'',category:'work',projectTag:'项目 B',priority:'med',status:'completed',inProgress:false,createdAt:completedAt,updatedAt:completedAt,startedAt:null,completedAt,dueDate:null,dueTime:null,activityLog:[]}},
  uDone:{deleted:false,task:{id:'uDone',title:'未标记完成项',description:'',category:'life',projectTag:null,priority:'low',status:'completed',inProgress:false,createdAt:completedAt,updatedAt:completedAt,startedAt:null,completedAt,dueDate:null,dueTime:null,activityLog:[]}},
 }
 let tree=renderReport()
 // Default: 全部项目 (3 completed)
 expect(byClass(tree,'journal-summary-number')[0].props.children).toBe(3)
 await byClass(tree,'journal-copy-report')[0].props.onClick()
 const allCopied=jest.mocked(Taro.setClipboardData).mock.calls.at(-1)![0].data
 expect(allCopied).toContain('A完成项')
 expect(allCopied).toContain('B完成项')
 expect(allCopied).toContain('未标记完成项')
 expect(allCopied).not.toContain('项目：')

 // Switch to 项目 A: 1 completed, preview and copy both exclude B and untagged
 const projectAButton=byClass(tree,'journal-project-chip').find(node=>node.props.children==='项目 A')!
 projectAButton.props.onClick()
 tree=renderReport()
 expect(byClass(tree,'journal-summary-number')[0].props.children).toBe(1)
 expect(JSON.stringify(tree)).toContain('A完成项')
 expect(JSON.stringify(tree)).toContain('A推进项')
 expect(JSON.stringify(tree)).toContain('A计划项')
 expect(JSON.stringify(tree)).not.toContain('B完成项')
 expect(JSON.stringify(tree)).not.toContain('未标记完成项')
 await byClass(tree,'journal-copy-report')[0].props.onClick()
 const filteredCopied=jest.mocked(Taro.setClipboardData).mock.calls.at(-1)![0].data
 expect(filteredCopied).toContain('项目：项目 A')
 expect(filteredCopied).toContain('A完成项')
 expect(filteredCopied).toContain('A推进项')
 expect(filteredCopied).toContain('A计划项')
 expect(filteredCopied).not.toContain('B完成项')
 expect(filteredCopied).not.toContain('未标记完成项')

 // Switch to monthly report while 项目 A is selected
 const periodTabs=nodes(tree,node=>node.props?.mode==='reports'&&typeof node.props?.onChange==='function')[0]
 periodTabs.props.onChange('month')
 tree=renderReport()
 expect(byClass(tree,'journal-summary-number')[0].props.children).toBe(1)
 await byClass(tree,'journal-copy-report')[0].props.onClick()
 const monthlyCopied=jest.mocked(Taro.setClipboardData).mock.calls.at(-1)![0].data
 expect(monthlyCopied).toContain('本月任务汇报')
 expect(monthlyCopied).toContain('项目：项目 A')
 expect(monthlyCopied).not.toContain('B完成项')

 // Switch back to 全部项目: restores all 3 completed tasks
 const allButton=byClass(tree,'journal-project-chip').find(node=>node.props.children==='全部项目')!
 allButton.props.onClick()
 tree=renderReport()
 expect(byClass(tree,'journal-summary-number')[0].props.children).toBe(3)
})

test('miniapp task editor supports typing a new project, reusing existing projects, explicit clearing, and keeping work/life category',()=>{
 let draft:TaskDraft={content:'准备汇报',priority:'med',category:'work',projectTag:null,dueDate:null,dueTime:null}
 const onChange=(next:TaskDraft)=>{draft=next}
 const renderDraft=()=>{mockCursor=0;return DraftFields({draft,onChange,existingProjects:['项目 A','项目 B']})}

 // Reuse existing project chip '项目 A'
 let tree=renderDraft()
 const chipA=byClass(tree,'sprite-project-chip').find(node=>node.props.children==='项目 A')!
 chipA.props.onClick()
 expect(draft.projectTag).toBe('项目 A')
 expect(draft.category).toBe('work')

 // Explicit clear sets projectTag to null without touching category
 tree=renderDraft()
 const clearBtn=byClass(tree,'sprite-project-clear')[0]
 clearBtn.props.onClick()
 expect(draft.projectTag).toBeNull()
 expect(draft.category).toBe('work')

 // Typing a brand new project name
 tree=renderDraft()
 byClass(tree,'sprite-project-input')[0].props.onInput({detail:{value:'  项目 C  '}})
 expect(draft.projectTag).toBe('  项目 C  ')
 expect(draft.category).toBe('work')
})

test('preview freezes exactly the edited text, independent of subsequent changes',()=>{
 let tree=renderReport()
 byClass(tree,'sprite-report-edit')[0].props.onClick()
 const value='精简周报\n\n只分享这一行'
 byClass(renderReport(),'sprite-report-input')[0].props.onInput({detail:{value}})
 byClass(renderReport(),'journal-share-report')[0].props.onClick()
 mockTasks={}
 tree=renderReport()
 const preview=nodes(tree,node=>node.props.draft?.content===value)[0]
 expect(preview.props.draft.completed).toBeNull()
 expect(preview.props.draft.days).toBe(7)
 expect(preview.props.draft.seconds).toBeNull()
})

test('generated report preview uses the filtered document, one title and no time by default',()=>{
 mockTasks={}
 const t=renderReport()
 byClass(t,'journal-copy-report')[0].props.onClick()
 const copied=jest.mocked(Taro.setClipboardData).mock.calls.at(-1)![0].data
 byClass(t,'journal-share-report')[0].props.onClick()
 const preview=nodes(renderReport(),node=>node.props.draft?.content===copied)[0]
 expect(preview.props.draft.title).toBe(copied.split('\n')[0])
 expect(preview.props.draft.completed).toBe(0)
 expect(preview.props.draft.seconds).toBeNull()
})

test('no share is created before confirmation and only selected fields are published',async()=>{
 const draft={account:'workspace',version:1,title:'任务周报',content:'本周手动编辑',days:7 as const,total:4,elapsed:123,completed:4,seconds:null}
 const render=()=>{mockCursor=0;return SharePreview({draft,onClose:jest.fn()})}
 let tree=render()
 expect(nodes(tree,n=>n.props.openType==='share')).toHaveLength(0)
 nodes(tree,n=>n.type==='toggle')[0].props.onChange({detail:{value:false}})
 byClass(tree,'share-title-input')[0].props.onInput({detail:{value:'  交付记录  '}})
 nodes(tree,n=>n.props.children==='永久')[0].props.onClick()
 expect(apiRequest).not.toHaveBeenCalled()
 const token='a'.repeat(43)
 jest.mocked(apiRequest).mockResolvedValueOnce({token,expiresAt:null})
 await byClass(render(),'share-confirm')[0].props.onClick()
 expect(apiRequest).toHaveBeenCalledWith(expect.objectContaining({
   header:{'X-Task-Sprite-Account':'workspace'},
   data:{title:'交付记录',content:'本周手动编辑',days:null,completed:null,seconds:null}
 }))
 tree=render()
 expect(byClass(tree,'share-confirm')[0].props).toMatchObject({
   'data-token':token,'data-title':'交付记录',openType:'share'
 })
})

test('failed report copy exposes the edited text for manual selection and allows retry',async()=>{
 const text='已编辑的周报\n包含换行'
 byClass(renderReport(),'sprite-report-edit')[0].props.onClick()
 byClass(renderReport(),'sprite-report-input')[0].props.onInput({detail:{value:text}})
 jest.mocked(Taro.setClipboardData).mockRejectedValueOnce({errMsg:'setClipboardData:fail'})
 await byClass(renderReport(),'journal-copy-report')[0].props.onClick()
 const failed=renderReport()
 const fallback=byClass(failed,'journal-copy-fallback')[0]
 expect(fallback.props.userSelect).toBe(true)
 expect(fallback.props.children).toBe(text)
 nodes(failed,node=>node.props.title==='复制未成功')[0].props.onClose()
 await byClass(renderReport(),'journal-copy-report')[0].props.onClick()
 expect(Taro.setClipboardData).toHaveBeenLastCalledWith({data:text})
 expect(JSON.stringify(byClass(renderReport(),'journal-copy-report'))).toContain('已复制')
})

import {renderToStaticMarkup} from 'react-dom/server'
import Taro from '@tarojs/taro'
import type { SpriteTask } from '@template/contracts'
import {Insights} from './insights'
const mockDidShow: Array<() => void> = []
let mockCanSync=false
let mockPeriod='week'
let mockTasks: Record<string,{task:SpriteTask;deleted:boolean}>={}
jest.mock('@tarojs/taro', () => ({__esModule:true,default:{hideHomeButton:jest.fn(async()=>({})),redirectTo:jest.fn()},useDidShow:(callback:()=>void)=>{mockDidShow.push(callback)},useDidHide:()=>undefined,useRouter:()=>({params:{period:mockPeriod}})}))
jest.mock('@tarojs/components', () => ({Button:({ariaLabel,...props}:any)=>require('react').createElement('button',{...props,'aria-label':ariaLabel??props['aria-label']}),Text:'span',View:'div',ScrollView:'scroll',Textarea:'textarea',Picker:'picker'}))
jest.mock('./visuals', () => ({PageHeading:'heading',Icon:({active,...props}:any)=>require('react').createElement('icon',{...props,'data-active':active}),Mascot:'mascot'}))
jest.mock('./cloud-access', () => ({CloudAccess:'access'}))
jest.mock('./runtime', () => ({useSprite:()=>({account:'',canSync:mockCanSync,state:{tasks:mockTasks},status:''}),connect:jest.fn(async()=>{}),synchronize:jest.fn(async()=>{}),getWorkspaceVersion:()=>0}))
jest.mock('./style.css', () => ({}))
beforeEach(()=>{jest.clearAllMocks();mockDidShow.length=0;mockCanSync=false;mockPeriod='week';mockTasks={}})
it.each(['stats','reports'] as const)('%s hides the native home affordance when the real page is shown', mode => {
  renderToStaticMarkup(<Insights mode={mode}/>)
  expect(Taro.hideHomeButton).not.toHaveBeenCalled()
  mockDidShow.forEach(callback=>callback())
  expect(Taro.hideHomeButton).toHaveBeenCalledTimes(1)
})

afterEach(()=>jest.useRealTimers())
test('statistics and reports share the same date range controls and full date format',()=>{
  jest.useFakeTimers()
  jest.setSystemTime(new Date(2026,10,14,12))
  const range=(mode:'stats'|'reports')=>{
    const markup=renderToStaticMarkup(<Insights mode={mode}/>)
    const match=markup.match(/<div class="sprite-range">([\s\S]*?)<\/div>/)
    expect(match).not.toBeNull()
    return match![1]
  }
  const statistics=range('stats'),reports=range('reports')
  expect(reports).toBe(statistics)
  expect(reports).toContain('aria-label="上一周期"')
  expect(reports).toContain('aria-label="下一周期"')
  expect(reports).toContain('2026.11.09')
  expect(reports).toContain('2026.11.15')
  expect(reports).toContain('aria-label="选择日期范围"')
  expect(reports).not.toContain('<picker ')
})

test('all three metric values have explicit matching number and unit elements',()=>{
 mockCanSync=true
 const markup=renderToStaticMarkup(<Insights mode='stats'/>)
 expect((markup.match(/class="metric-number"/g)||[])).toHaveLength(3)
 expect((markup.match(/class="metric-unit"/g)||[])).toHaveLength(3)
})
test('monthly statistics use a complete seven-column calendar without scrolling',()=>{
 jest.useFakeTimers();jest.setSystemTime(new Date(2026,10,14,12));mockCanSync=true;mockPeriod='month'
 const markup=renderToStaticMarkup(<Insights mode='stats'/>)
 expect(markup).toContain('journal-calendar-grid')
 expect(markup).toContain('aria-label="2026-11-01，完成0项"')
 expect(markup).toContain('aria-label="2026-11-30，完成0项"')
 expect(markup).not.toContain('<scroll')
})
test('report preview uses natural page flow instead of a fixed inner scroll area',()=>{
 mockCanSync=true
 const markup=renderToStaticMarkup(<Insights mode='reports'/>)
 expect(markup).toMatch(/<div class="sprite-report-document sprite-report-preview"/)
 expect(markup).not.toContain('<scroll')
 expect(markup).toContain('编辑内容')
})

jest.mock('./journal-header',()=>({JournalHeader:'header',TaskPaperArt:'art'}))
jest.mock('./journal.css',()=>({}))

test.each([
 ['2026-11-14T09:00:59+08:00','0','分'],
 ['2026-11-14T10:01:01+08:00','1','小时'],
])('duration metrics omit seconds for completion %s',(completedAt,value,unit)=>{
 jest.useFakeTimers();jest.setSystemTime(new Date(2026,10,14,12));mockCanSync=true
 mockTasks={timed:{deleted:false,task:{id:'timed',title:'timed',description:'',priority:'med',status:'completed',inProgress:false,dueDate:null,dueTime:null,createdAt:'2026-11-14T09:00:00+08:00',updatedAt:completedAt,startedAt:'2026-11-14T09:00:00+08:00',completedAt}}}
 const markup=renderToStaticMarkup(<Insights mode='stats'/>)
 expect(markup).not.toContain('秒')
 expect(markup).toContain(`<span class="metric-number">${value}</span><span class="metric-unit">${unit}</span>`)
})

test('report mode renders project filter options without introducing a scroll container',()=>{
 jest.useFakeTimers();jest.setSystemTime(new Date(2026,10,14,12));mockCanSync=true
 mockTasks={
  a:{deleted:false,task:{id:'a',title:'项目A任务',description:'',category:'work',projectTag:'项目 A',priority:'med',status:'completed',inProgress:false,dueDate:null,dueTime:null,createdAt:'2026-11-14T09:00:00+08:00',updatedAt:'2026-11-14T10:00:00+08:00',startedAt:null,completedAt:'2026-11-14T10:00:00+08:00'}},
  u:{deleted:false,task:{id:'u',title:'无项目任务',description:'',projectTag:null,priority:'med',status:'todo',inProgress:false,dueDate:null,dueTime:null,createdAt:'2026-11-14T09:00:00+08:00',updatedAt:'2026-11-14T09:00:00+08:00',startedAt:null,completedAt:null}},
 }
 const markup=renderToStaticMarkup(<Insights mode='reports'/>)
 expect(markup).toContain('全部项目')
 expect(markup).toContain('项目 A')
 expect(markup).toContain('无项目')
 expect(markup).not.toContain('<scroll')
})

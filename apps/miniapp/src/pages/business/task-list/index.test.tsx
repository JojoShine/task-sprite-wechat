import type {ReactElement,ReactNode} from 'react'
import Taro from '@tarojs/taro'
import TaskList from './index'
import {removeTask} from '../../../components/business/task-sprite/runtime'
let mockVersion=1
let mockShow: Array<() => void> = []
let mockHide: Array<() => void> = []
const mockSetState = jest.fn()
const mockTask={id:'task',title:'完整任务内容',description:'',priority:'med',status:'todo',inProgress:false,createdAt:'2026-11-14T09:00:00+08:00',updatedAt:'2026-11-14T09:00:00+08:00',dueDate:null,dueTime:null}
jest.mock('react',()=>({...jest.requireActual('react'),useEffect:()=>undefined,useState:(value:unknown)=>[value,mockSetState],useRef:(value:unknown)=>({current:value})}))
jest.mock('@tarojs/components',()=>({Button:'button',Text:'span',View:'div',Input:'input',Picker:'picker'}))
jest.mock('@tarojs/taro',()=>({__esModule:true,default:{showModal:jest.fn(),showToast:jest.fn(),navigateTo:jest.fn(),hideHomeButton:jest.fn(async()=>({}))},useDidShow:(fn:()=>void)=>mockShow.push(fn),useDidHide:(fn:()=>void)=>mockHide.push(fn)}))
jest.mock('../../../components/business/task-sprite/runtime',()=>({useSprite:()=>({account:'workspace',authenticated:true,canSync:true,license:{},state:{tasks:{task:{task:mockTask,deleted:false}},conflicts:{}},status:'已同步',busy:false}),getWorkspaceVersion:()=>mockVersion,removeTask:jest.fn(),getTask:()=>mockTask,taskStatus:()=> '接下来',timing:()=>'',connect:jest.fn(),synchronize:jest.fn(),saveTask:jest.fn(),chooseVersion:jest.fn(),signOut:jest.fn()}))
jest.mock('../../../components/business/task-sprite/visuals',()=>({Icon:'icon',Mascot:'mascot'}))
jest.mock('../../../components/business/task-sprite/navigation-bar',()=>({TaskNavigation:'navigation'}))
jest.mock('../../../components/business/task-sprite/style.css',()=>({}))
function find(node:ReactNode,matches:(element:ReactElement)=>boolean):ReactElement{
  if(Array.isArray(node)){for(const child of node){try{return find(child,matches)}catch{}}}
  else if(node&&typeof node==='object'&&'props'in node){const element=node as ReactElement;if(matches(element))return element;return find(element.props.children,matches)}
  throw new Error('Element missing')
}
beforeEach(()=>{jest.clearAllMocks();mockVersion=1;mockShow=[];mockHide=[]})
test('shows the creation date and a task deletion entry',()=>{
  const tree=TaskList()
  expect(JSON.stringify(tree)).toContain('创建于 2026.11.14')
  expect(find(tree,node=>node.props['aria-label']==='删除任务 完整任务内容')).toBeDefined()
})
test.each([false,true])('deletes only after confirmation: %s',async confirm=>{
  jest.mocked(Taro.showModal).mockResolvedValue({confirm,cancel:!confirm,errMsg:''})
  await find(TaskList(),node=>node.props['aria-label']==='删除任务 完整任务内容').props.onClick()
  expect(removeTask).toHaveBeenCalledTimes(confirm?1:0)
  if(confirm)expect(removeTask).toHaveBeenCalledWith('task')
})
test('does not delete in a different workspace after confirmation opens',async()=>{
  jest.mocked(Taro.showModal).mockImplementationOnce(async()=>{mockVersion++;return {confirm:true,cancel:false,errMsg:''}})
  await find(TaskList(),node=>node.props['aria-label']==='删除任务 完整任务内容').props.onClick()
  expect(removeTask).not.toHaveBeenCalled()
  expect(Taro.showToast).toHaveBeenCalled()
})
test('reports a failed deletion without claiming success',async()=>{
  jest.mocked(Taro.showModal).mockResolvedValue({confirm:true,cancel:false,errMsg:''})
  jest.mocked(removeTask).mockImplementationOnce(()=>{throw new Error('storage full')})
  await find(TaskList(),node=>node.props['aria-label']==='删除任务 完整任务内容').props.onClick()
  expect(Taro.showToast).toHaveBeenCalledWith(expect.objectContaining({icon:'none'}))
})

jest.mock('../../../components/business/task-sprite/journal-header',()=>({JournalHeader:'header',TaskPaperArt:'art'}))
jest.mock('../../../components/business/task-sprite/journal.css',()=>({}))

test('returning to tasks does not request a full render or hide the native home button again',()=>{
  TaskList()
  mockHide.forEach(callback=>callback())
  mockShow.forEach(callback=>callback())
  expect(mockSetState).not.toHaveBeenCalled()
  expect(Taro.hideHomeButton).not.toHaveBeenCalled()
})

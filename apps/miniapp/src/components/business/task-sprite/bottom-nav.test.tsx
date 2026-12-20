import Taro from '@tarojs/taro'
import { BottomNav } from './components'
jest.mock('@tarojs/components',()=>({Button:'button',Text:'span',View:'div',ScrollView:'scroll',Textarea:'textarea'}))
jest.mock('@tarojs/taro',()=>({__esModule:true,default:{redirectTo:jest.fn(async()=>({}))}}))
jest.mock('./visuals',()=>({Icon:'icon'}))
beforeEach(()=>jest.clearAllMocks())
test.each(['tasks','stats','reports'] as const)('%s has exactly one selected icon without changing the three labels',active=>{
 const buttons=BottomNav({active}).props.children
 expect(buttons.filter((button:any)=>button.props.children[0].props.active)).toHaveLength(1)
 expect(buttons.map((button:any)=>button.props.children[1].props.children)).toEqual(['任务','统计','汇报'])
 expect(buttons.find((button:any)=>button.props['aria-current']==='page').props.children[0].props.active).toBe(true)
})
test('only changing tabs navigates, with no redundant navigation on the active item',()=>{
 const buttons=BottomNav({active:'tasks'}).props.children
 buttons[0].props.onClick()
 expect(Taro.redirectTo).not.toHaveBeenCalled()
 buttons[1].props.onClick()
 expect(Taro.redirectTo).toHaveBeenCalledWith({url:'/pages/business/task-statistics/index'})
})

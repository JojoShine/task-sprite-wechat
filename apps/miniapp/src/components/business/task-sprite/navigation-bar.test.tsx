import { renderToStaticMarkup } from 'react-dom/server'
import Taro from '@tarojs/taro'
import { TaskNavigation, navigationGeometry, navigateTaskBack } from './navigation-bar'

jest.mock('@tarojs/components',()=>({Button:({ariaLabel,...props}:any)=>require('react').createElement('button',{...props,'aria-label':ariaLabel}),Text:'span',View:'div'}))
jest.mock('@tarojs/taro',()=>({__esModule:true,default:{getWindowInfo:jest.fn(()=>({statusBarHeight:59,windowWidth:430})),getMenuButtonBoundingClientRect:jest.fn(()=>({top:65,height:32,left:333})),getCurrentPages:jest.fn(()=>[{}]),navigateBack:jest.fn(async()=>({})),redirectTo:jest.fn(async()=>({})),onWindowResize:jest.fn(),offWindowResize:jest.fn()},useDidShow:jest.fn()}))
jest.mock('./visuals',()=>({Icon:'icon'}))
jest.mock('./style.css',()=>({}))
beforeEach(()=>jest.clearAllMocks())
test('centers the title with the real iPhone capsule and keeps the complete status inset',()=>{
 expect(navigationGeometry(59,430,{top:65,height:32,left:333})).toEqual({statusBarHeight:59,navigationHeight:44,titleInset:109})
})
test('uses Android capsule spacing rather than assuming a 44px navigation row',()=>{
 expect(navigationGeometry(24,360,{top:32,height:32,left:273})).toEqual({statusBarHeight:24,navigationHeight:48,titleInset:99})
})
test('uses safe title space while capsule geometry is unavailable',()=>{
 expect(navigationGeometry(20,320,{top:0,height:0,left:0})).toEqual({statusBarHeight:20,navigationHeight:44,titleInset:96})
})
test('main pages have a centered title and no accidental home or back action',()=>{
 const markup=renderToStaticMarkup(<TaskNavigation title='任务统计'/> )
 expect(markup).toContain('任务统计')
 expect(markup).toContain('height:103px')
 expect(markup).not.toContain('<button')
})
test('detail pages provide an accessible return action',()=>{
 expect(renderToStaticMarkup(<TaskNavigation title='授权与设备' back/>)).toContain('aria-label="返回"')
})
test('returns to the prior page when a stack exists',async()=>{
 jest.mocked(Taro.getCurrentPages).mockReturnValueOnce([{},{}] as never)
 await navigateTaskBack()
 expect(Taro.navigateBack).toHaveBeenCalledWith({delta:1})
 expect(Taro.redirectTo).not.toHaveBeenCalled()
})
test('returns a directly opened detail page to tasks instead of leaving a dead back button',async()=>{
 await navigateTaskBack()
 expect(Taro.redirectTo).toHaveBeenCalledWith({url:'/pages/business/task-list/index'})
 expect(Taro.navigateBack).not.toHaveBeenCalled()
})

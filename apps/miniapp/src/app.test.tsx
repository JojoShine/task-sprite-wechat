import { renderToStaticMarkup } from 'react-dom/server'
import Taro, { useLaunch, useDidShow, usePageNotFound } from '@tarojs/taro'
import App from './app'
import { startWechatIdentity, showCloudSync } from './components/business/task-sprite/runtime'
jest.mock('@tarojs/taro',()=>({__esModule:true,default:{reLaunch:jest.fn(async()=>({})),onNetworkStatusChange:jest.fn()},useLaunch:jest.fn(),usePageNotFound:jest.fn(),useDidShow:jest.fn(),useDidHide:jest.fn()}))
jest.mock('./components/business/task-sprite/runtime',()=>({startWechatIdentity:jest.fn(()=>new Promise(()=>{})),showCloudSync:jest.fn(),hideCloudSync:jest.fn(),recoverCloudSync:jest.fn()}))
beforeEach(()=>jest.clearAllMocks())
test('renders the entry page without waiting for network identity recognition',()=>{
 expect(renderToStaticMarkup(App({children:<span>任务首页</span>}))).toContain('任务首页')
 const launch=jest.mocked(useLaunch).mock.calls[0][0]
 launch({} as never)
 expect(startWechatIdentity).toHaveBeenCalledTimes(1)
 expect(Taro.reLaunch).not.toHaveBeenCalled()
})
test('an obsolete experience entry recovers to tasks without a manual home tap',()=>{
 App({children:null})
 expect(usePageNotFound).toHaveBeenCalledTimes(1)
 const recover=jest.mocked(usePageNotFound).mock.calls[0][0]
 recover({path:'pages/portal/index',query:{},isEntryPage:true})
 expect(Taro.reLaunch).toHaveBeenCalledWith({url:'/pages/business/task-list/index'})
})

test('share entry skips WeChat identity and sync, then resumes on regular entry',()=>{
 App({children:null})
 const launch=jest.mocked(useLaunch).mock.calls[0][0]
 const show=jest.mocked(useDidShow).mock.calls[0][0]
 const share={path:'pages/business/task-report-share/index'} as never
 launch(share)
 show(share)
 expect(startWechatIdentity).not.toHaveBeenCalled()
 expect(showCloudSync).not.toHaveBeenCalled()
 show({path:'pages/business/task-list/index'} as never)
 expect(startWechatIdentity).toHaveBeenCalledTimes(1)
 expect(showCloudSync).toHaveBeenCalledTimes(1)
})

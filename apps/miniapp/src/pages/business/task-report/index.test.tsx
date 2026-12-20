import { useShareAppMessage } from '@tarojs/taro'
import Report from './index'
import { TASK_REPORT_SHARE_PATH } from '../../../core/navigation/routes'

jest.mock('@tarojs/taro',()=>({useDidShow:jest.fn(),useShareAppMessage:jest.fn()}))
jest.mock('../../../components/business/task-sprite/insights',()=>({Insights:'insights'}))
jest.mock('../../../assets/task-sprite/journal/report-sunset.jpg',()=>'/cover.jpg')

test('native share uses the prepared card and never sends content or workspace in its path',()=>{
  Report()
  const share=jest.mocked(useShareAppMessage).mock.calls[0][0]
  const token='x'.repeat(43)
  const target={dataset:{token,title:'活动周报',content:'仅供测试',account:'private'}}
  expect(share({from:'button',target} as never)).toEqual({
    title:'活动周报',path:TASK_REPORT_SHARE_PATH+'?token='+token,imageUrl:'/cover.jpg'
  })
  expect(share({from:'menu',target} as never)).toMatchObject({title:'Task Sprite',path:'/pages/business/task-list/index'})
})

import Taro, { useDidShow, useShareAppMessage } from '@tarojs/taro'
import { Insights } from '../../../components/business/task-sprite/insights'
import { TASK_LIST_PATH, TASK_REPORT_SHARE_PATH } from '../../../core/navigation/routes'
import cover from '../../../assets/task-sprite/journal/report-sunset.jpg'

export default function Report(): JSX.Element {
  useDidShow(() => { void Taro.hideShareMenu().catch(()=>undefined) })
  useShareAppMessage(({from,target}) => {
    const data = (target as {dataset?:{token:string;title:string}} | undefined)?.dataset
    if (from !== 'button' || !data?.token) return {title:'Task Sprite',path:TASK_LIST_PATH,imageUrl:cover}
    return {title:data.title, path:TASK_REPORT_SHARE_PATH+'?token='+data.token, imageUrl:cover}
  })
  return <Insights mode='reports'/>
}

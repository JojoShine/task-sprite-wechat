import { memo, type ReactNode } from 'react'
import { Image, Text, View } from '@tarojs/components'
import { TaskNavigation } from './navigation-bar'
import tasks from '../../../assets/task-sprite/journal/tasks-header-ios.png'
import stats from '../../../assets/task-sprite/journal/stats-header-ios.png'
import sunset from '../../../assets/task-sprite/journal/report-sunset.jpg'
import meadow from '../../../assets/task-sprite/journal/meadow.jpg'
import active from '../../../assets/task-sprite/journal/card-active-ios.png'
import todo from '../../../assets/task-sprite/journal/card-todo-ios.png'
import completed from '../../../assets/task-sprite/journal/card-completed-ios.png'

const titles={tasks:'Task Sprite',stats:'任务统计',reports:'周期汇报',shared:'汇报详情',devices:'授权与设备'}
export const JournalHeader = memo(function JournalHeader({kind,date,children}:{kind:keyof typeof titles;date?:string;children?:ReactNode}) {
  const evening=kind==='reports'||kind==='shared'
  const scenery = <View className='journal-horizon'>
    <Image className='journal-scenery' src={evening?sunset:meadow} mode={evening?'widthFix':'aspectFill'}/>
    <View className='journal-sky'/>
  </View>
  return <View className={`journal-header journal-header-${kind}`}>
    <TaskNavigation title={titles[kind]} back={kind==='devices'} backdrop={scenery}>
      {children ?? (!evening?<View className='journal-header-copy'>
        {date?<Text className='journal-date'>{date}</Text>:null}
        <Text className='journal-headline'>{kind==='tasks'?'我的任务':'完成概览'}</Text>
        <Image className='journal-header-art' src={kind==='tasks'?tasks:stats} mode='aspectFit'/>
      </View>:null)}
    </TaskNavigation>
  </View>
})

export function TaskPaperArt({state}:{state:'active'|'todo'|'completed'}) {
  return <Image className='journal-task-art' src={{active,todo,completed}[state]} mode='aspectFit'/>
}

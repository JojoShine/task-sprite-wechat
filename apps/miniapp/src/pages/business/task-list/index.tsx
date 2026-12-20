import { useEffect, useRef, useState } from 'react'
import Taro, { useDidShow, useDidHide } from '@tarojs/taro'
import { Button, Input, Text, View } from '@tarojs/components'
import type { SpriteTask } from '@template/contracts'
import { TASK_BIND_PATH, TASK_EDIT_PATH, TASK_PRIVACY_PATH, TASK_BREAKDOWN_PATH } from '../../../core/navigation/routes'
import { signOut, saveTask, removeTask, getWorkspaceVersion, getTask, synchronize, taskStatus, timing, useSprite } from '../../../components/business/task-sprite/runtime'
import { JournalHeader, TaskPaperArt } from '../../../components/business/task-sprite/journal-header'
import { Icon, Mascot } from '../../../components/business/task-sprite/visuals'
import { DateRangeSheet } from '../../../components/business/task-sprite/date-range'
import { CloudAccess } from '../../../components/business/task-sprite/cloud-access'
import { BottomNav } from '../../../components/business/task-sprite/components'
import { categoryLabel, taskContent, transitionTask, selectTasks, type TaskView, type DateRange } from '../../../components/business/task-sprite/task-tools'
import { localDay } from '../../../components/business/task-sprite/localDay'
import { deadlineLabel } from '../../../components/business/task-sprite/deadlines'
import '../../../components/business/task-sprite/style.css'
import '../../../components/business/task-sprite/journal.css'
export default function TaskList(): JSX.Element {
  const { account, authenticated, canSync, license, state, status } = useSprite()
  const [view, setView] = useState<TaskView>('all')
  const [keyword, setKeyword] = useState('')
  const [created, setCreated] = useState<DateRange>({start:'',end:''})
  const [choosingDates, setChoosingDates] = useState(false)
  const [limit, setLimit] = useState(20)
  const visible = useRef(true)
  const [, clock] = useState(0)
  useDidShow(() => { visible.current = true })
  useDidHide(() => { visible.current = false })
  const all = Object.values(state.tasks).flatMap(row => row.task && !row.deleted ? [row.task] : [])
  const hasTimedTasks = all.some(task => task.inProgress && task.status === 'todo' && task.executionState !== 'waiting')
  useEffect(() => {
    if (!account || !hasTimedTasks) return
    const timer = setInterval(() => { if (visible.current) clock(value => value + 1) }, 10000)
    return () => clearInterval(timer)
  }, [account, hasTimedTasks])
  const tasks = selectTasks(all,view,keyword,created)
  const displayed = tasks.slice(0,limit)
  const searching = !!keyword.trim() || !!created.start || !!created.end
  const clearSearch = () => { setKeyword('');setCreated({start:'',end:''});setLimit(20) }
  async function change(task: SpriteTask, action: 'start' | 'complete' | 'restore' | 'pause' | 'wait') {
    try {
      const now = new Date().toISOString()
      saveTask(transitionTask(task, action, now))
    } catch { await Taro.showToast({ title: '操作未保存，请检查本机存储空间后重试', icon: 'none' }) }
  }
  async function remove(task: SpriteTask) {
    const version = getWorkspaceVersion()
    const original = JSON.stringify(getTask(task.id))
    const choice = await Taro.showModal({title:'删除这项任务？',content:'联网后会同步删除其他设备上的同一项任务。',confirmText:'删除',confirmColor:'#b65f49'})
    if (!choice.confirm) return
    try {
      if (version !== getWorkspaceVersion() || original !== JSON.stringify(getTask(task.id))) throw new Error('TASK_CHANGED')
      removeTask(task.id)
    } catch { await Taro.showToast({title:'删除未完成，任务可能已更新，请刷新后重试。',icon:'none'}) }
  }
  const now=new Date()
  const dateText=`${now.getMonth()+1}月${now.getDate()}日 · ${['周日','周一','周二','周三','周四','周五','周六'][now.getDay()]}`
  const synced=status.startsWith('已同步'),syncing=status.startsWith('同步中')||status.startsWith('保存中')||status.startsWith('正在读取云端')
  return <View className={'sprite-page sprite-home-page sprite-with-nav journal-page'+(canSync?' journal-has-add':'')}>
    <JournalHeader kind='tasks' date={dateText}/>
    <View className='sprite-sync-strip'><View className='sprite-sync-status'><Icon name='sync' color='green' size={15}/><Text>{!authenticated?'尚未登录':!canSync?(license?'授权不可用':'尚未授权'):syncing?'正在同步':synced?'云端已同步':'等待同步'}</Text></View><Button className='sprite-link' onClick={()=>void Taro.navigateTo({url:TASK_BIND_PATH})}><Text>授权与设备</Text><Icon name='right' color='green' size={14}/></Button></View>
    <View className='sprite-composer' onClick={()=>void Taro.navigateTo({url:TASK_BREAKDOWN_PATH})}><Icon name='sparkle' color='green' size={23}/><Text>输入一句话，拆解任务…</Text><View className='journal-breakdown-button'>拆解</View></View>
    {canSync?<><View className='sprite-task-search'><View className='sprite-search-field'><Icon name='search' size={20}/><Input className='sprite-search-input' value={keyword} placeholder='搜索任务关键词' confirmType='search' onInput={event=>{setKeyword(event.detail.value);setLimit(20)}}/>{keyword?<Button className='sprite-search-clear' ariaLabel='清除关键词' onClick={()=>{setKeyword('');setLimit(20)}}><Icon name='close' color='muted' size={15}/></Button>:null}</View><Button className={`sprite-date-filter ${created.start||created.end?'is-filtered':''}`} onClick={()=>{setChoosingDates(true)}}><Icon name='calendar' size={18}/><Text>日期</Text><Icon name='down' size={12}/></Button></View>{searching?<View className='sprite-search-result'><Text>找到 {tasks.length} 项{created.start||created.end?` · 创建于 ${created.start||'不限'} — ${created.end||'不限'}`:''}</Text><Button className='sprite-link' onClick={clearSearch}>重置</Button></View>:null}</>:null}
    <View className='sprite-task-tabs'>{(['all','todo','progress','completed'] as const).map(value=><Button key={value} className={`sprite-task-tab ${view===value?'is-selected':''}`} aria-pressed={view===value} onClick={()=>{setView(value);setLimit(20)}}><Text>{({all:'全部',todo:'待办',progress:'进行中',completed:'已完成'})[value]}</Text><Text className='sprite-task-tab-count'>{all.filter(task=>value==='all'||(value==='progress'?task.status==='todo'&&task.inProgress:task.status===value)).length}</Text>{view===value?<View className='sprite-period-indicator'/>:null}</Button>)}</View>
    {!canSync?<View className='sprite-empty sprite-guest-empty'><Mascot kind='ghost' width={64}/><CloudAccess/></View>:<>
      <View className='sprite-task-list'>{displayed.map(task=>{
        const inProgress=task.inProgress&&task.status==='todo',overdue=taskStatus(task)==='逾期提醒'
        const createdDay=localDay(new Date(task.createdAt)),shortCreated=createdDay.slice(createdDay.startsWith(String(now.getFullYear()))?5:0).replace(/-/g,'.')
        return <View className={inProgress?'sprite-active-shell':''} key={task.id}><View className={`sprite-task ${inProgress?'is-active':''} ${task.status==='completed'?'is-completed':''} ${overdue?'is-overdue':''}`}>
          <View className='journal-task-body'>
            <TaskPaperArt state={inProgress?'active':task.status==='completed'?'completed':'todo'}/>
            <Text className='sprite-status'>{taskStatus(task)}</Text>
            <Text className='sprite-task-title' onClick={()=>void Taro.navigateTo({url:`${TASK_EDIT_PATH}?id=${encodeURIComponent(task.id)}`})}>{taskContent(task)}</Text>
            {task.status!=='completed'?<View className='sprite-task-meta'>{task.category?<View className='journal-task-meta-item'><Icon name={task.category==='work'?'work':'life'} size={13}/><Text>{categoryLabel(task.category)}</Text></View>:null}{task.projectTag?<View className='journal-task-meta-item journal-task-project'><Text>{task.projectTag}</Text></View>:null}<View className='journal-task-meta-item'><Icon name='flag' size={13}/><Text>{({high:'高',med:'中',low:'低'})[task.priority]}优先级</Text></View>{task.dueDate?<View className='journal-task-meta-item'><Icon name='calendar' size={13}/><Text>{deadlineLabel(task.dueDate,task.dueTime)}</Text></View>:null}</View>:task.projectTag?<View className='sprite-task-meta'><View className='journal-task-meta-item journal-task-project'><Text>{task.projectTag}</Text></View></View>:null}
          </View>
          <View className='sprite-task-bottom'>
            <View className='sprite-task-secondary'>{inProgress?<View className='journal-active-timing'><Icon name='clock' size={15}/><Text>{timing(task)}</Text></View>:<><Text className='sprite-created-at' aria-label={`创建于 ${createdDay.replace(/-/g,'.')}`}>{`创建于 ${shortCreated}`}</Text>{task.status==='completed'||task.startedAt?<Text className='sprite-task-timing'>· {task.startedAt?timing(task):'未记录用时'}</Text>:null}</>}</View>
            <View className='sprite-task-controls'>
              {inProgress?<>{task.executionState==='waiting'?<Button className='sprite-secondary journal-resume-button' onClick={()=>void change(task,'start')}><Icon name='play' color='green' size={15}/><Text>继续做</Text></Button>:<Button className='sprite-secondary journal-wait-button' onClick={()=>void change(task,'wait')}><Icon name='clock' color='green' size={15}/><Text>等待结果</Text></Button>}<Button className='sprite-secondary journal-pause-button' onClick={()=>void change(task,'pause')}><Icon name='pause' color='green' size={16}/><Text>暂停</Text></Button><Button className='sprite-primary sprite-complete-button' onClick={()=>void change(task,'complete')}><Icon name='check' color='white' size={17}/><Text>完成</Text></Button></>:<>
                {task.status==='todo'?<Button className='sprite-secondary sprite-start-button' ariaLabel={task.startedAt?'继续做':'开始做'} onClick={()=>void change(task,'start')}><Icon name='play' color='muted' size={15}/><Text>{task.startedAt?'继续做':'开始做'}</Text></Button>:null}
                <Button className='sprite-link sprite-delete-task' aria-label={`删除任务 ${task.title}`} onClick={()=>remove(task)}><Icon name='trash' color='muted' size={18}/></Button>
                {task.status==='completed'?<Button className='sprite-link sprite-restore-task' onClick={()=>void change(task,'restore')}><Icon name='restore' size={18}/><Text>恢复</Text></Button>:null}
              </>}
            </View>
          </View>
        </View></View>
      })}</View>
      {tasks.length>limit?<Button className='sprite-link sprite-load-more' onClick={()=>setLimit(value=>value+20)}>加载更多（剩余 {tasks.length-limit} 项）</Button>:null}
      {!tasks.length?<View className='sprite-empty'><Mascot kind='ghost' width={62}/><Text>{searching?'没有匹配的任务，试试更换关键词或日期。':view==='completed'?'还没有完成记录，慢慢来。':'给今天留一点小目标。'}</Text></View>:null}
      {!synced&&!syncing&&account?<Text className='sprite-history-note' onClick={()=>void synchronize()}>{status} · 点击重试</Text>:null}
    </>}
    {canSync?<View className='journal-add-dock'><Button className='sprite-primary sprite-manual-add' onClick={()=>void Taro.navigateTo({url:TASK_EDIT_PATH})}><Icon name='plus' color='white' size={21}/><Text>添加任务</Text></Button></View>:null}
    {choosingDates?<DateRangeSheet title='按创建日期筛选' value={created} allowClear onApply={value=>{setCreated(value);setLimit(20);setChoosingDates(false)}} onClose={()=>setChoosingDates(false)}/>:null}
    <View className='sprite-footer'><Text onClick={()=>void Taro.navigateTo({url:TASK_PRIVACY_PATH})}>服务协议与隐私说明</Text>{authenticated?<Text onClick={()=>void(async()=>{const choice=await Taro.showModal({title:'退出登录？',content:'离线修改会保留在本机，下次登录同一账号后继续同步。',confirmText:'退出登录'});if(choice.confirm){await signOut()}})()}>退出登录</Text>:null}</View>
    <Text className='sprite-footer-credit'>Powered by TBTParent</Text>
    <BottomNav active='tasks'/>
  </View>
}

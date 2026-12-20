import { TaskNavigation } from '../../../components/business/task-sprite/navigation-bar'
import { useState } from 'react'
import Taro, { useRouter } from '@tarojs/taro'
import { Button, Text, View, Textarea } from '@tarojs/components'
import { getTask, removeTask, saveTask, timing, uniqueId, useSprite, getWorkspaceVersion } from '../../../components/business/task-sprite/runtime'
import { localDay } from '../../../components/business/task-sprite/localDay'
import { contentFields, extractProjectTags, taskContent, validateProjectTag, type TaskDraft } from '../../../components/business/task-sprite/task-tools'
import editGhost from './assets/ghost-edit-ios.png'
import { PageHeading, Mascot, Icon } from '../../../components/business/task-sprite/visuals'
import { CloudAccess } from '../../../components/business/task-sprite/cloud-access'
import { DraftFields } from '../../../components/business/task-sprite/components'
import '../../../components/business/task-sprite/style.css'
export default function TaskEdit(): JSX.Element {
  const {canSync,state}=useSprite()
  const [workspaceVersion]=useState(getWorkspaceVersion)
  const id=useRouter().params.id||''
  const [original,setOriginal]=useState(()=>getTask(id))
  const [draft,setDraft]=useState<TaskDraft>({content:original?taskContent(original):'',priority:original?.priority||'med',category:original?.category||null,projectTag:original?.projectTag??null,dueDate:original?.dueDate||null,dueTime:original?.dueTime||null})
  const allTasks=Object.values(state.tasks).flatMap(row=>row.task&&!row.deleted?[row.task]:[])
  const existingProjects=extractProjectTags(allTasks)
  const [error,setError]=useState('')
  const [note,setNote]=useState('')
  const [addingNote,setAddingNote]=useState(false)
  function updateNotes(removeId?:string) {
    try {
      if(workspaceVersion!==getWorkspaceVersion())throw new Error('授权工作区已变化，请返回列表。')
      const task=getTask(id);if(!task)throw new Error('任务已不存在。')
      if(!removeId && (!note.trim() || [...note.trim()].length>2000))throw new Error('跟进记录需要1–2000个字。')
      const now=new Date().toISOString(),followUps=removeId?(task.followUps||[]).filter(step=>step.id!==removeId):[...(task.followUps||[]),{id:uniqueId(),content:note.trim(),createdAt:now}]
      const next={...task,followUps,updatedAt:now};saveTask(next);setOriginal(next);setNote('');setAddingNote(false);setError('')
    }catch(error){setError(error instanceof Error?error.message:'保存失败')}
  }
  const timeLabel=(value:string)=>{const date=new Date(value);return `${localDay(date)===localDay(new Date())?'今天':`${date.getMonth()+1}月${date.getDate()}日`} ${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`}
  async function save() {
    try {
      if(workspaceVersion!==getWorkspaceVersion())throw new Error('授权工作区已变化，请返回列表后重新编辑。')
      const old=id?getTask(id):undefined
      if(id&&!old)throw new Error('这项任务已被删除，请返回列表。')
      const now=new Date().toISOString()
      const projectTag=validateProjectTag(draft.projectTag)
      saveTask({...old,id:old?.id||uniqueId(),...contentFields(draft.content),priority:draft.priority,category:draft.category,projectTag,dueDate:draft.dueDate,dueTime:draft.dueTime,createdAt:old?.createdAt||now,updatedAt:now,status:old?.status||'todo',inProgress:old?.inProgress||false,executionState:old?.executionState,activityLog:old?.activityLog,startedAt:old?.startedAt||null,completedAt:old?.completedAt||null})
      await Taro.navigateBack()
    } catch(error) {setError(error instanceof Error?error.message:'保存失败，请检查本机存储空间。')}
  }
  return <View className={`sprite-page sprite-edit-page${canSync && (!id || original) ? ' has-edit-actions' : ''}`}><TaskNavigation title='编辑任务' back/><PageHeading title='把这件事，安排好。' width={32} mascot={{src:editGhost,width:1299,height:1211,bounds:[22,88,1277,1123]}}/>{!canSync?<CloudAccess/>:id&&!original?<Text>这项任务已不存在，请返回列表。</Text>:<><DraftFields draft={draft} onChange={setDraft} existingProjects={existingProjects}/>{original?<View className='sprite-follow-ups'><View className='sprite-heading'><Text className='sprite-subtitle'>跟进记录 · {original.followUps?.length||0}</Text><Button className='sprite-secondary' onClick={()=>setAddingNote(!addingNote)}>{addingNote?'收起':'+ 记录进展'}</Button></View>{addingNote?<View className='sprite-progress-composer'><View className='sprite-progress-field'><Textarea className='sprite-progress-input' placeholderClass='sprite-progress-placeholder' value={note} maxlength={2000} placeholder='记录本次进展、沟通结果或下一步安排…' onInput={event=>setNote(event.detail.value)}/></View><View className='sprite-progress-actions'><Text className='sprite-muted'>{note.length} / 2000</Text><Button className='sprite-primary' disabled={!note.trim()} onClick={()=>updateNotes()}>保存进展</Button></View></View>:null}{(original.followUps||[]).map(step=><View key={step.id} className='sprite-follow-up'><View className='sprite-follow-up-heading'><Text className='sprite-muted'>{timeLabel(step.createdAt)}</Text><Button className='sprite-follow-up-delete' aria-label='删除跟进记录' onClick={()=>void(async()=>{const choice=await Taro.showModal({title:'删除这条跟进记录？',confirmText:'删除'});if(choice.confirm)updateNotes(step.id)})()}><Icon name='trash' color='muted' size={18}/></Button></View><Text className='sprite-follow-up-content'>{step.content}</Text></View>)}</View>:null}{original?<View className='sprite-timing'><Text className='sprite-subtitle'>任务时间</Text><View className='sprite-time-row'><Text>开始时间</Text><Text>{original.startedAt?timeLabel(original.startedAt):'未记录'}</Text></View><View className='sprite-time-row'><Text>完成时间</Text><Text>{original.completedAt?timeLabel(original.completedAt):'尚未完成'}</Text></View><View className='sprite-time-row'><Text>已用时</Text><Text>{timing(original).replace(/^总用时 |^已用时 /,'')}</Text></View></View>:null}{error?<Text className='sprite-message'>{error}</Text>:null}<View className='sprite-edit-footer'><View className='sprite-art-rule'><Mascot kind='sitting' width={45}/></View><Text className='sprite-footer-credit'>Powered by TBTParent</Text></View>
    <View className='sprite-edit-actions'>
      {original?<Button className='sprite-link sprite-danger' onClick={()=>void(async()=>{const choice=await Taro.showModal({title:'删除这项任务？',content:'联网后会同步删除其他设备上的同一项任务。',confirmText:'删除'});if(choice.confirm){try{if(workspaceVersion!==getWorkspaceVersion())throw new Error('SESSION_CHANGED');removeTask(original.id);await Taro.navigateBack()}catch{setError('删除失败，请重试。')}}})()}>删除任务</Button>:null}
      <Button className='sprite-primary sprite-save' disabled={!draft.content.trim()} onClick={()=>void save()}>保存任务</Button>
    </View></>}</View>
}

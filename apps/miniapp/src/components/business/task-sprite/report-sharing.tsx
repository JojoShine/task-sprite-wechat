import { useEffect, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { Button, Input, Switch, Text, View } from '@tarojs/components'
import type { ReportShareRecord, ReportShareRequest, SharedReport } from '@template/contracts'
import { apiRequest } from '../../../core/api/client'
import { Sheet } from './components'
import { formatDuration } from './task-tools'

const url = '/task-sprite/report-shares'
const lifetimes = [1,7,30,null] as const

export function ReportDocument({report}:{report:Omit<SharedReport,'expiresAt'>}) {
  const lines = report.content.split('\n')
  if (lines[0] === report.title) lines.shift()
  const period = lines[0]?.startsWith('周期：') ? lines.shift() : null
  return <View className='shared-document'>
    <Text className='shared-title'>{report.title}</Text>
    {period?<Text className='shared-date'>{period}</Text>:null}
    {report.completed !== null || report.seconds !== null ? <View className='shared-summary'>
      {report.completed !== null ? <Text>已完成 {report.completed} 项</Text> : null}
      {report.seconds !== null ? <Text>累计用时 {formatDuration(report.seconds)}</Text> : null}
    </View> : null}
    {lines.map((line,index)=><Text key={index} className={/^[一二三]、/.test(line)?'shared-heading':line?'shared-line':'shared-space'}>{line||' '}</Text>)}
  </View>
}

export type ShareDraft = ReportShareRequest & {account:string; version:number; total:number; elapsed:number}
type Ready = {token:string;expiresAt:string|null}
function expiry(value:string|null) {
  if (!value) return '永久有效'
  const d = new Date(value)
  return d.toLocaleDateString()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')+' 到期'
}

export function SharePreview({draft,onClose}:{draft:ShareDraft;onClose:()=>void}) {
  const [title,setTitle] = useState(draft.title)
  const [days,setDays] = useState(draft.days)
  const [completed,setCompleted] = useState(draft.completed)
  const [seconds,setSeconds] = useState(draft.seconds)
  const [ready,setReady] = useState<Ready>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const sending = useRef(false)
  const report:ReportShareRequest = {title:title.trim(),content:draft.content,days,completed,seconds}
  async function create() {
    if (sending.current || !report.title) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      setReady(await apiRequest<Ready>({url,method:'POST',header:{'X-Task-Sprite-Account':draft.account},data:report,timeout:15000}))
    } catch (e) {
      const reason = e instanceof Error ? e.message : ''
      setError(reason==='HTTP_403'?'授权或工作区已变更，请返回重试。':reason==='HTTP_429'?'生成过于频繁，请稍后再试。':'生成失败，请检查网络或在管理分享中查看。')
    } finally { setBusy(false); sending.current = false }
  }
  return <Sheet title={ready?'分享卡片已生成':'分享预览'} onClose={()=>{if(!busy) onClose()}}>
    {!ready?<View className='share-settings'>
      <Text>卡片标题</Text>
      <Input className='share-title-input' value={title} maxlength={64} disabled={busy} placeholder='填写分享标题' onInput={e=>setTitle(e.detail.value)}/>
      <View className='share-setting'><Text>显示完成数量</Text><Switch color='#405f3e' checked={completed!==null} disabled={busy} onChange={e=>setCompleted(e.detail.value?draft.total:null)}/></View>
      <View className='share-setting'><Text>显示累计用时</Text><Switch color='#405f3e' checked={seconds!==null} disabled={busy} onChange={e=>setSeconds(e.detail.value?draft.elapsed:null)}/></View>
      <Text>有效期</Text>
      <View className='share-lifetimes'>{lifetimes.map(value=><Button key={String(value)} className={days===value?'sprite-primary':'sprite-secondary'} aria-pressed={days===value} disabled={busy} onClick={()=>setDays(value)}>{value?value+' 天':'永久'}</Button>)}</View>
      <Text className='share-hint'>收到卡片的人都能阅读，包括转发接收者。请检查下方正文，尤其是生活事项和后续计划。</Text>
    </View>:<Text className='share-hint'>{expiry(ready.expiresAt)} · 可在「管理分享」中撤销。后续编辑不会改变此版本。</Text>}
    <ReportDocument report={report}/>
    {error?<Text className='sprite-message'>{error}</Text>:null}
    {ready?<Button className='sprite-primary share-confirm' id='send-report' openType='share' data-token={ready.token} data-title={report.title}>发送给微信好友或群聊</Button>
      :<Button className='sprite-primary share-confirm' disabled={busy||!report.title} loading={busy} onClick={create}>确认并生成分享卡片</Button>}
    <Button className='sprite-link share-dismiss' disabled={busy} onClick={onClose}>{ready?'完成':'返回修改'}</Button>
  </Sheet>
}

export function ShareManager({onClose}:{onClose:()=>void}) {
  const [items,setItems] = useState<ReportShareRecord[]>()
  const [error,setError] = useState('')
  useEffect(()=>{
    apiRequest<ReportShareRecord[]>({url}).then(setItems).catch(()=>setError('读取失败，请关闭后重试。'))
  },[])
  async function revoke(item:ReportShareRecord) {
    const {confirm}=await Taro.showModal({title:'撤销这份分享？',content:'所有收到这张卡片的人将无法再次打开汇报。',confirmText:'撤销分享'})
    if (!confirm) return
    setError('')
    try { await apiRequest({url:url+'/'+item.id,method:'DELETE'}) }
    catch (e) {
      if (!(e instanceof Error && e.message==='HTTP_404')) { setError('撤销失败，请重试。'); return }
    }
    setItems(current=>current?.filter(row=>row.id!==item.id))
  }
  return <Sheet title='管理分享' onClose={onClose} contentHeight='auto'>
    <Text className='share-hint'>{error || (!items?'正在读取…':items.length?'此微信账号创建的有效卡片，包含尚未发送的卡片。':'暂无有效分享')}</Text>
    {items?.map(item=><View className='share-setting' key={item.id}>
      <View><Text>{item.title}</Text><Text className='share-hint'>{new Date(item.createdAt).toLocaleString()} 创建</Text><Text className='share-hint'>{expiry(item.expiresAt)}</Text></View>
      <Button className='sprite-link sprite-danger' onClick={()=>void revoke(item)}>撤销</Button>
    </View>)}
  </Sheet>
}

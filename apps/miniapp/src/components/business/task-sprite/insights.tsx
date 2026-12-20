import { ShareManager, SharePreview, type ShareDraft } from './report-sharing'
import { useEffect, useState } from 'react'
import Taro, { useDidShow, useDidHide, useRouter } from '@tarojs/taro'
import { Button, ScrollView, Text, Textarea, View } from '@tarojs/components'
import { TASK_REPORT_PATH } from '../../../core/navigation/routes'
import { useSprite, getWorkspaceVersion } from './runtime'
import { buildReport, categoryLabel, extractProjectTags, formatDuration, normalizeProjectTag, trendLabel, periodRange, taskStats, validRange, type DateRange, type LabelFilter as LabelChoice, type Period, type ProjectFilter } from './task-tools'
import { localDay } from './localDay'
import { Icon } from './visuals'
import { useCopyFeedback } from './use-copy-feedback'
import { JournalHeader } from './journal-header'
import { DateRangeSheet } from './date-range'
import { CompletionCalendar } from './completion-calendar'
import { CloudAccess } from './cloud-access'
import { useHideHomeButton } from './use-hide-home-button'
import { BottomNav, LabelFilter, Sheet, PeriodTabs } from './components'
import './style.css'
import './journal.css'
function MetricValue({value,unit}:{value:number;unit:string}) {
  return <View className={`metric-value ${String(value).length>4?'is-long':''}`}><Text className='metric-number'>{value}</Text><Text className='metric-unit'>{unit}</Text></View>
}
function MetricDuration({seconds}:{seconds:number}) {
  const totalMinutes=Math.max(0,Math.floor(seconds/60)),hours=Math.floor(totalMinutes/60),minutes=totalMinutes%60
  const value=hours||minutes,unit=hours?'小时':'分'
  const detail=hours&&minutes?`${minutes}分`:''
  return <><MetricValue value={value} unit={unit}/>{detail?<Text className='metric-detail'>{detail}</Text>:null}</>
}
export function Insights({mode}:{mode:'stats'|'reports'}):JSX.Element {
  useHideHomeButton()
  const {account,authenticated,canSync,state}=useSprite()
  const params=useRouter().params
  const [period,setPeriod]=useState<Period>(()=>(['day','week','month','custom'].includes(params.period||'')?params.period:'week') as Period)
  const [range,setRange]=useState<DateRange>(()=>{const value={start:params.start||'',end:params.end||''};return validRange(value)?value:periodRange(period)})
  const [label,setLabel]=useState<LabelChoice>(params.label==='work'||params.label==='life'?params.label:'all')
  const [project,setProject]=useState<ProjectFilter>(()=>params.project==='__none__'?null:params.project?decodeURIComponent(params.project):undefined)
  const [drafts,setDrafts]=useState<Record<string,string>>({})
  const [visible,setVisible]=useState(true)
  const [error,setError]=useState('')
  const [share,setShare]=useState<ShareDraft|'manage'|null>(null)
  const [editingReport,setEditingReport]=useState(false)
  const [choosingLabel,setChoosingLabel]=useState(false)
  const [choosingRange,setChoosingRange]=useState(false)
  useDidShow(()=>{setVisible(true)});useDidHide(()=>setVisible(false))
  const tasks=Object.values(state.tasks).flatMap(row=>row.task&&!row.deleted?[row.task]:[])
  const projects=extractProjectTags(tasks)
  const projectList=typeof project==='string'&&!projects.includes(project)?[project,...projects]:projects
  const hasUntagged=tasks.some(task=>!normalizeProjectTag(task.projectTag))
  const reportProject=mode==='reports'?project:undefined
  const valid=validRange(range),stats=valid?taskStats(tasks,range,label,reportProject):null
  const generated=valid?buildReport(tasks,range,label,period,reportProject):''
  const projectKey=reportProject===undefined?'__all__':reportProject===null?'__none__':reportProject
  const key=`${account}:${getWorkspaceVersion()}:${period}:${range.start}:${range.end}:${label}:${projectKey}`,text=drafts[key]??generated
  const clipboard = useCopyFeedback(text)
  function previewShare() {
    if (!stats) return
    if (text.length>50000) { setError('汇报超过 5 万字，请精简后再分享。'); return }
    setError('')
    setEditingReport(false)
    setShare({
      account, version:getWorkspaceVersion(),
      title:text===generated?generated.split('\n')[0]:({day:'任务日报',week:'任务周报',month:'任务月报',custom:'周期汇报'})[period],
      content:text, days:7, total:stats.completed.length, elapsed:Math.floor(stats.seconds),
      completed:text===generated?stats.completed.length:null, seconds:null
    })
  }
  async function regenerate(){if(drafts[key]!==undefined&&drafts[key]!==generated){const choice=await Taro.showModal({title:'重新整理汇报？',content:'将替换你在本周期编辑过的汇报文字。',confirmText:'重新整理'});if(!choice.confirm)return}setDrafts(current=>{const next={...current};delete next[key];return next})}
  function movePeriod(direction:number) {
    if(!validRange(range))return
    const start=new Date(range.start+'T12:00:00'),end=new Date(range.end+'T12:00:00')
    if(period==='month'){start.setDate(1);start.setMonth(start.getMonth()+direction);end.setFullYear(start.getFullYear(),start.getMonth()+1,0)}
    else {const amount=period==='week'?7:period==='day'?1:Math.round((end.getTime()-start.getTime())/86400000)+1;start.setDate(start.getDate()+amount*direction);end.setDate(end.getDate()+amount*direction)}
    setRange({start:localDay(start),end:localDay(end)})
  }
  return <View className={'sprite-page sprite-insights-page sprite-with-nav journal-page'+(mode==='reports'?' sprite-report-page':' sprite-stats-page')}>
    <JournalHeader kind={mode}/>
    <PeriodTabs mode={mode} value={period} onChange={value=>{if(value==='custom'){setChoosingRange(true);return}setPeriod(value);setRange(periodRange(value))}}/>
    <View className='sprite-range'>
      <Button className='sprite-link sprite-range-arrow' ariaLabel='上一周期' onClick={()=>movePeriod(-1)}><Icon name='left' size={19}/></Button>
      <Button className='journal-range-trigger' ariaLabel='选择日期范围' onClick={()=>setChoosingRange(true)}><Text>{range.start.replaceAll('-','.')}</Text><Text>—</Text><Text>{range.end.replaceAll('-','.')}</Text></Button>
      <Button className='sprite-link sprite-range-arrow' ariaLabel='下一周期' onClick={()=>movePeriod(1)}><Icon name='right' size={19}/></Button>
    </View>
    {choosingRange?<DateRangeSheet value={range} onApply={value=>{setRange(value);setPeriod('custom');setChoosingRange(false)}} onClose={()=>setChoosingRange(false)}/>:null}
    {choosingLabel?<Sheet title='任务标签' compact onClose={()=>setChoosingLabel(false)}><LabelFilter value={label} onChange={value=>{setLabel(value);setChoosingLabel(false)}}/></Sheet>:null}
    {!canSync?<View className='sprite-empty'><CloudAccess/></View>:!stats?<Text className='sprite-message'>请选择有效的起止日期，结束日期不能早于开始日期。</Text>:mode==='stats'?<>
      <View className='sprite-metrics journal-panel'>
        <View><Text>已完成</Text><MetricValue value={stats.completed.length} unit='项'/></View>
        <View><Text>累计用时</Text><MetricDuration seconds={stats.seconds}/></View>
        <View><Text>平均用时</Text><MetricDuration seconds={stats.average}/></View>
      </View>
      <Text className='journal-metric-note'>用时仅统计有完整时间记录的任务。</Text>
      {period==='month'?<CompletionCalendar days={stats.trend}/>:<View className='journal-panel journal-trend-panel'>
        <View className='journal-panel-heading'><View><Icon name='statistics' color='green' size={20}/><Text>{period==='week'?'本周完成':period==='day'?'今日完成':'完成趋势'}</Text></View>{stats.trend.length>7?<Text className='journal-chart-hint'>左右滑动 · {stats.monthly?'按月':'每日'}</Text>:null}</View>
        <ScrollView scrollX enhanced showScrollbar={false} className='sprite-chart-scroll'><View className={`sprite-chart ${stats.trend.length>7?'is-scrollable':''}`} style={{width:stats.trend.length>7?`${stats.trend.length*76}rpx`:'100%'}}>{stats.trend.map(day=><View className='sprite-chart-column' key={day.key}><View className='sprite-chart-track'><View className={`sprite-chart-bar ${!day.count?'is-zero':''}`} style={{height:day.count?Math.max(8,day.count/Math.max(1,...stats.trend.map(item=>item.count))*126)+'rpx':'4rpx'}}>{day.count||stats.trend.length<=7?<Text className='sprite-chart-count'>{day.count}</Text>:null}</View></View><Text className='sprite-chart-label'>{trendLabel(day.key,period,stats.monthly)}</Text></View>)}</View></ScrollView>
      </View>}
      <View className='journal-panel journal-priorities'>
        <View className='journal-panel-heading'><View><Icon name='flag' size={20}/><Text>优先级分布</Text></View><Button className='sprite-link journal-label-filter' ariaLabel='筛选任务标签' onClick={()=>setChoosingLabel(true)}><Text>{label==='all'?'全部标签':categoryLabel(label)}</Text><Icon name='down' color='muted' size={12}/></Button></View>
        <View className='journal-priority-bar'>{(['high','med','low'] as const).map(value=><View key={value} className={`priority-${value}`} style={{width:`${stats.completed.length?stats.priorities[value]/stats.completed.length*100:0}%`}}/>)}</View>
        <View className='journal-priority-legend'>{(['high','med','low'] as const).map(value=><View key={value}><View className={`priority-${value}`}/><Text>{({high:'高',med:'中',low:'低'})[value]}</Text><Text>{stats.priorities[value]}</Text></View>)}</View>
        <View className='journal-category-summary'><Text>工作 {stats.labels.work}</Text><Text>生活 {stats.labels.life}</Text><Text>未标记 {stats.labels.untagged}</Text></View>
      </View>
      <Button className='sprite-secondary sprite-save journal-report-entry' onClick={()=>void Taro.redirectTo({url:`${TASK_REPORT_PATH}?period=${period}&start=${range.start}&end=${range.end}&label=${label}`})}><Icon name='reports' color='green' size={20}/><Text>整理{({day:'今日',week:'本周',month:'本月',custom:'周期'})[period]}汇报</Text></Button>
    </>:<>
      <View className='journal-project-filter' aria-label='按项目筛选汇报'>
        <Button className={`journal-project-chip ${project===undefined?'chosen':''}`} aria-pressed={project===undefined} onClick={()=>setProject(undefined)}>全部项目</Button>
        {projectList.map(name=><Button key={name} className={`journal-project-chip ${project===name?'chosen':''}`} aria-pressed={project===name} onClick={()=>setProject(name)}>{name}</Button>)}
        {projectList.length>0&&hasUntagged?<Button className={`journal-project-chip ${project===null?'chosen':''}`} aria-pressed={project===null} onClick={()=>setProject(null)}>无项目</Button>:null}
      </View>
      <View className='sprite-report-summary journal-panel'><View><Text>{({day:'今日',week:'本周',month:'本月',custom:'本期'})[period]}完成</Text><Text className='journal-summary-number'>{stats.completed.length}</Text><Text>项</Text></View><View><Text>累计用时</Text><Text className='journal-summary-duration'>{formatDuration(stats.seconds)}</Text></View></View>
      <View className='sprite-report-actions journal-panel'><Button className='sprite-link' onClick={()=>void regenerate()}><Icon name='sync' size={20}/><Text>重新整理</Text></Button><Button className='sprite-link sprite-report-edit' onClick={()=>setEditingReport(!editingReport)}><Icon name={editingReport?'check':'edit'} size={20}/><Text>{editingReport?'完成编辑':'编辑内容'}</Text></Button></View>
      <View className='journal-document-shell'>
        {editingReport?<View className='sprite-report-document'><Textarea disableDefaultPadding autoHeight className='sprite-report-input' value={text} focus maxlength={-1} onInput={event=>setDrafts(current=>({...current,[key]:event.detail.value}))}/></View>:<View className='sprite-report-document sprite-report-preview' onClick={()=>setEditingReport(true)}>{text.split('\n').map((line,index)=><Text key={index} className={!line?'report-document-spacer':index===0?'report-document-title':/^[一二三]、/.test(line)?'report-document-heading':/^\d+\.\s/.test(line)?'report-document-task':'report-document-line'}>{line?line.split(/(\d{4}-\d{2}-\d{2})/).map((part,partIndex)=>/^\d{4}-\d{2}-\d{2}$/.test(part)?<Text className='journal-report-date' key={partIndex}>{part}</Text>:part):' '}</Text>)}</View>}
      </View>
      {clipboard.status==='failed'||clipboard.status==='manual'?<Sheet title={clipboard.status==='manual'?'长按复制汇报':'复制未成功'} onClose={clipboard.dismiss}>
        <Text className='sprite-muted'>请长按下方正文，选择「全选」后复制。</Text>
        <Text className='journal-copy-fallback' selectable userSelect>{text}</Text>
      </Sheet>:null}
      <View className='report-buttons'>
        <Button className='sprite-secondary journal-copy-report' disabled={!text.trim()||clipboard.status==='pending'} loading={clipboard.status==='pending'} onClick={clipboard.copy}><Icon name={clipboard.status==='copied'?'check':'copy'} size={18}/><Text>{clipboard.status==='copied'?'已复制':'复制内容'}</Text></Button>
        <Button className='sprite-primary journal-share-report' disabled={!text.trim()} onClick={previewShare}>分享汇报</Button>
      </View>
    </>}
    {mode==='reports'&&authenticated?<Button className='sprite-link share-dismiss' onClick={()=>setShare('manage')}>管理分享</Button>:null}
    {share==='manage'&&authenticated?<ShareManager key={getWorkspaceVersion()} onClose={()=>setShare(null)}/>:null}
    {share&&share!=='manage'&&canSync&&share.account===account&&share.version===getWorkspaceVersion()?<SharePreview draft={share} onClose={()=>setShare(null)}/>:null}
    {error?<Text className='sprite-message'>{error}</Text>:null}
    <Text className='sprite-footer-credit'>Powered by TBTParent</Text><BottomNav active={mode}/>
  </View>
}

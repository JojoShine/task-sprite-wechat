import { useState } from 'react'
import { Button, Text, View } from '@tarojs/components'
import { Sheet } from './components'
import { Icon } from './visuals'
import { localDay } from './localDay'
import { validRange, type DateRange } from './task-tools'

export function rangeMonthCells(month:string):Array<string|null> {
  const [year,number]=month.split('-').map(Number)
  const first=new Date(year,number-1,1,12)
  const offset=(first.getDay()+6)%7
  const count=new Date(year,number,0,12).getDate()
  return Array.from({length:42},(_,index)=>index<offset||index>=offset+count?null:localDay(new Date(year,number-1,index-offset+1,12)))
}
export function shiftRangeMonth(month:string,direction:number):string {
  const date=new Date(month+'-01T12:00:00')
  date.setMonth(date.getMonth()+direction)
  return localDay(date).slice(0,7)
}
export function selectRangeDay(range:DateRange,day:string,selectingEnd:boolean):DateRange {
  if(!selectingEnd||!range.start)return {start:day,end:''}
  return day<range.start?{start:day,end:range.start}:{start:range.start,end:day}
}
export function DateRangeSheet({value,onApply,onClose,allowClear=false,title='选择日期范围'}:{value:DateRange;onApply:(range:DateRange)=>void;onClose:()=>void;allowClear?:boolean;title?:string}) {
  const [draft,setDraft]=useState<DateRange>({...value})
  const [month,setMonth]=useState((value.start||localDay()).slice(0,7))
  const [selectingEnd,setSelectingEnd]=useState(false)
  const choose=(day:string)=>{setDraft(selectRangeDay(draft,day,selectingEnd));setSelectingEnd(!selectingEnd||!draft.start)}
  return <Sheet title={title} onClose={onClose} contentHeight='auto'>
    <View className='journal-range-selection'>
      <Button className={!selectingEnd?'is-selecting':''} onClick={()=>{setSelectingEnd(false);if(draft.start)setMonth(draft.start.slice(0,7))}}><Text>开始日期</Text><Text>{draft.start.replace(/-/g,'.')||'请选择'}</Text></Button>
      <Text className='journal-range-separator'>—</Text>
      <Button className={selectingEnd?'is-selecting':''} onClick={()=>{setSelectingEnd(!!draft.start);if(draft.end)setMonth(draft.end.slice(0,7))}}><Text>结束日期</Text><Text>{draft.end.replace(/-/g,'.')||'请选择'}</Text></Button>
    </View>
    <View className='journal-range-month'><Button className='sprite-link' ariaLabel='上个月' onClick={()=>setMonth(shiftRangeMonth(month,-1))}><Icon name='left' size={18}/></Button><Text>{month.slice(0,4)}年{Number(month.slice(5))}月</Text><Button className='sprite-link' ariaLabel='下个月' onClick={()=>setMonth(shiftRangeMonth(month,1))}><Icon name='right' size={18}/></Button></View>
    <View className='journal-calendar-week'>{['一','二','三','四','五','六','日'].map(day=><Text key={day}>{day}</Text>)}</View>
    <View className='journal-range-grid'>{rangeMonthCells(month).map((day,index)=>day?<Button key={day} className={`journal-range-day${day===draft.start?' is-start':''}${day===draft.end?' is-end':''}${draft.start&&draft.end&&day>draft.start&&day<draft.end?' is-between':''}${day===localDay()?' is-today':''}`} ariaLabel={day} aria-pressed={day===draft.start||day===draft.end} onClick={()=>choose(day)}><Text>{Number(day.slice(8))}</Text></Button>:<View key={`empty-${index}`}/>)}</View>
    <Text className='journal-range-help'>{selectingEnd?'再点一天，确定结束日期。':'点选开始日期，再点结束日期；可跨月选择。'}</Text>
    <View className='journal-range-actions'>{allowClear?<Button className='sprite-secondary' onClick={()=>onApply({start:'',end:''})}>清除筛选</Button>:null}<Button className='sprite-primary journal-apply-range' disabled={!validRange(draft)} onClick={()=>onApply({...draft})}>确定范围</Button></View>
  </Sheet>
}

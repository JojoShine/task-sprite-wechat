import { useState } from 'react'
import { Button, Text, View } from '@tarojs/components'
import { Icon } from './visuals'
import { localDay } from './localDay'

type Day = {key:string;count:number}
export function calendarDays(days:Day[]):Array<Day|null> {
  if(!days.length)return []
  const offset=(new Date(days[0].key+'T12:00:00').getDay()+6)%7
  const cells:Array<Day|null>=[...Array<null>(offset).fill(null),...days]
  while(cells.length%7)cells.push(null)
  return cells
}

export function CompletionCalendar({days}:{days:Day[]}) {
  const [chosen,setChosen]=useState('')
  const today=localDay()
  const selected=days.find(day=>day.key===chosen)||days.find(day=>day.key===today)||days.filter(day=>day.key<today).at(-1)||days[0]
  const max=Math.max(1,...days.map(day=>day.count))
  return <View className='journal-calendar journal-panel'>
    <View className='journal-panel-heading'><View><Icon name='calendar' color='green' size={20}/><Text>每日完成</Text></View><View className='journal-heat-legend'><Text>少</Text>{[0,1,2,3,4].map(level=><View key={level} className={`heat-level-${level}`}/>)}<Text>多</Text></View></View>
    <View className='journal-calendar-week'>{['一','二','三','四','五','六','日'].map(day=><Text key={day}>{day}</Text>)}</View>
    <View className='journal-calendar-grid'>{calendarDays(days).map((day,index)=>day?<Button key={day.key} className={`journal-calendar-day heat-level-${day.count?Math.max(1,Math.ceil(day.count/max*4)):0}${day.key>today?' is-future':''}${day.key===selected?.key?' is-selected':''}`} ariaLabel={`${day.key}，完成${day.count}项`} aria-pressed={day.key===selected?.key} onClick={()=>setChosen(day.key)}><Text>{Number(day.key.slice(8))}</Text></Button>:<View key={`blank-${index}`} className='journal-calendar-blank'/>)}</View>
    {selected?<View className='journal-calendar-selection'><Icon name='calendar' color='green' size={16}/><Text>{Number(selected.key.slice(5,7))}月{Number(selected.key.slice(8))}日 · 完成{selected.count}项</Text></View>:null}
  </View>
}

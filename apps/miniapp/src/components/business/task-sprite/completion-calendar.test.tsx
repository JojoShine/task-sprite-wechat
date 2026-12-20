import { renderToStaticMarkup } from 'react-dom/server'
import { calendarDays, CompletionCalendar } from './completion-calendar'
jest.mock('@tarojs/components',()=>({Button:({ariaLabel,...props}:any)=>require('react').createElement('button',{...props,'aria-label':ariaLabel}),Text:'span',View:'div'}))
jest.mock('./visuals',()=>({Icon:'icon'}))
afterEach(()=>jest.useRealTimers())
test('month calendar starts on Monday, places Sunday correctly and preserves every daily count',()=>{
 const days=Array.from({length:30},(_,index)=>({key:`2026-11-${String(index+1).padStart(2,'0')}`,count:index===13?6:0}))
 const cells=calendarDays(days)
 expect(cells).toHaveLength(42)
 expect(cells.slice(0,6)).toEqual(Array(6).fill(null))
 expect(cells[6]).toEqual(days[0])
 expect(cells[19]).toEqual(days[13])
 expect(cells[35]).toEqual(days[29])
 expect(cells.filter(Boolean)).toEqual(days)
})
test('calendar renders all days without scrolling, using actual counts and an accessible selected day',()=>{
 jest.useFakeTimers();jest.setSystemTime(new Date(2026,10,14,12))
 const days=Array.from({length:30},(_,index)=>({key:`2026-11-${String(index+1).padStart(2,'0')}`,count:index===13?6:0}))
 const markup=renderToStaticMarkup(<CompletionCalendar days={days}/>)
 expect((markup.match(/<button/g)||[])).toHaveLength(30)
 expect(markup).toContain('aria-pressed="true" aria-label="2026-11-14，完成6项"')
 expect(markup).toContain('完成6项')
 expect(markup).not.toContain('<scroll')
})
test('empty and leap-month grids contain neither missing dates nor invented data',()=>{
 expect(calendarDays([])).toEqual([])
 const days=Array.from({length:29},(_,index)=>({key:`2028-02-${String(index+1).padStart(2,'0')}`,count:0}))
 expect(calendarDays(days).filter(Boolean)).toEqual(days)
})

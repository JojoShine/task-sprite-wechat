import type { ReactElement, ReactNode } from 'react'
import { DateRangeSheet, rangeMonthCells, selectRangeDay, shiftRangeMonth } from './date-range'
let mockState:any[]=[]
let mockCursor=0
jest.mock('react',()=>({...jest.requireActual('react'),useState:(initial:any)=>{
 const index=mockCursor++
 if(!(index in mockState))mockState[index]=typeof initial==='function'?initial():initial
 return [mockState[index],(next:any)=>{mockState[index]=typeof next==='function'?next(mockState[index]):next}]
}}))
jest.mock('@tarojs/components',()=>({Button:'button',Text:'span',View:'div',ScrollView:'scroll',Textarea:'textarea'}))
jest.mock('@tarojs/taro',()=>({__esModule:true,default:{}}))
jest.mock('./visuals',()=>({Icon:'icon'}))
function find(node:ReactNode,match:(node:ReactElement)=>boolean):ReactElement {
 if(Array.isArray(node)){for(const child of node){try{return find(child,match)}catch{}}}
 else if(node&&typeof node==='object'&&'props'in node){const element=node as ReactElement;if(match(element))return element;return find(element.props.children,match)}
 throw new Error('Element missing')
}
beforeEach(()=>{mockState=[];mockCursor=0})
test('range grid keeps all dates, Monday alignment, leap days and year navigation',()=>{
 const november=rangeMonthCells('2026-11')
 expect(november).toHaveLength(42);expect(november[6]).toBe('2026-11-01')
 expect(november.filter(Boolean)).toHaveLength(30)
 expect(rangeMonthCells('2028-02').filter(Boolean)).toHaveLength(29)
 expect(shiftRangeMonth('2026-12',1)).toBe('2027-01')
 expect(shiftRangeMonth('2027-01',-1)).toBe('2026-12')
})
test('two taps select an ordered inclusive range, including a single day',()=>{
 const first=selectRangeDay({start:'',end:''},'2026-11-14',false)
 expect(first).toEqual({start:'2026-11-14',end:''})
 expect(selectRangeDay(first,'2026-11-09',true)).toEqual({start:'2026-11-09',end:'2026-11-14'})
 expect(selectRangeDay(first,'2026-11-14',true)).toEqual({start:'2026-11-14',end:'2026-11-14'})
})
test('one sheet collects both endpoints, and only confirmation updates the parent',()=>{
 const value={start:'2026-11-09',end:'2026-11-15'},onApply=jest.fn(),onClose=jest.fn()
 const render=()=>{mockCursor=0;return DateRangeSheet({value,onApply,onClose})}
 let tree=render();find(tree,node=>node.props.ariaLabel==='2026-11-12').props.onClick()
 tree=render();expect(find(tree,node=>node.props.className==='sprite-primary journal-apply-range').props.disabled).toBe(true)
 find(tree,node=>node.props.ariaLabel==='2026-11-10').props.onClick()
 tree=render();expect(onApply).not.toHaveBeenCalled()
 find(tree,node=>node.props.className==='sprite-primary journal-apply-range').props.onClick()
 expect(onApply).toHaveBeenCalledWith({start:'2026-11-10',end:'2026-11-12'})
 expect(value).toEqual({start:'2026-11-09',end:'2026-11-15'})
})
test('selecting across months preserves the first endpoint and cancellation does not apply',()=>{
 const value={start:'2026-12-01',end:'2026-12-31'},onApply=jest.fn(),onClose=jest.fn()
 const render=()=>{mockCursor=0;return DateRangeSheet({value,onApply,onClose})}
 let tree=render();find(tree,node=>node.props.ariaLabel==='2026-12-31').props.onClick()
 tree=render();find(tree,node=>node.props.ariaLabel==='下个月').props.onClick()
 tree=render();find(tree,node=>node.props.ariaLabel==='2027-01-02').props.onClick()
 tree=render();find(tree,node=>node.props.className==='sprite-primary journal-apply-range').props.onClick()
 expect(onApply).toHaveBeenCalledWith({start:'2026-12-31',end:'2027-01-02'})
 onApply.mockClear();tree.props.onClose();expect(onClose).toHaveBeenCalled();expect(onApply).not.toHaveBeenCalled()
})

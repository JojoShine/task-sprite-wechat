import { PeriodTabs } from './components'
jest.mock('@tarojs/components', () => ({Button:'button',Text:'span',View:'div',ScrollView:'scroll',Textarea:'textarea'}))
jest.mock('@tarojs/taro', () => ({__esModule:true,default:{}}))
jest.mock('./visuals', () => ({Icon:'icon'}))
test('statistics renders one explicit selected indicator below its label and retains switching', () => {
  const onChange=jest.fn(), tree=PeriodTabs({mode:'stats',value:'week',onChange})
  const buttons=tree.props.children
  expect(buttons.filter((button:any)=>button.props['aria-pressed'])).toHaveLength(1)
  expect(buttons[1].props.children[0].props.children).toBe('本周')
  expect(buttons[1].props.children[1].props.className).toBe('sprite-period-indicator')
  expect(buttons[0].props.children[1]).toBeNull()
  buttons[2].props.onClick()
  expect(onChange).toHaveBeenCalledWith('month')
})
test('report tabs match statistics selection geometry while preserving report labels', () => {
  const onChange=jest.fn()
  const buttons=PeriodTabs({mode:'reports',value:'month',onChange}).props.children
  const statistics=PeriodTabs({mode:'stats',value:'month',onChange:jest.fn()}).props.children
  expect(buttons.map((button:any)=>button.props.className)).toEqual(statistics.map((button:any)=>button.props.className))
  expect(buttons[2].props.children[1]?.props.className).toBe('sprite-period-indicator')
  expect(buttons.filter((button:any)=>button.props.children[1]!==null)).toHaveLength(1)
  expect(buttons.map((button:any)=>button.props.children[0].props.children)).toEqual(['日报','周报','月报','自定义'])
  buttons[0].props.onClick()
  expect(onChange).toHaveBeenCalledWith('day')
})

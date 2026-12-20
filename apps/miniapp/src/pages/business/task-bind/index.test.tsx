import Taro from '@tarojs/taro'
import type { ReactElement, ReactNode } from 'react'
import TaskBind from './index'
import { claimLicense, connect, issueLicense } from '../../../components/business/task-sprite/runtime'
import { apiRequest } from '../../../core/api/client'
let mockStates: unknown[] = []
let mockIndex = 0
let mockAuthenticated = true
let mockIdentity = 'ready'
let mockAccount = ''
let mockShow: (()=>void) | undefined
let mockCurrentLicense: unknown = {accountId:'workspace'}
let mockVisibleLicense: unknown = null
jest.mock('react', () => ({ ...jest.requireActual('react'), useEffect: () => undefined, useRef: (value: unknown) => ({current:value}), useState: (initial: unknown) => {
  const index = mockIndex++
  if (!(index in mockStates)) mockStates[index] = initial
  return [mockStates[index], (value: unknown) => { mockStates[index] = value }]
} }))
jest.mock('@tarojs/components', () => ({ Button: 'button', Input: 'input', Text: 'span', View: 'div' }))
jest.mock('@tarojs/taro', () => ({ __esModule: true, default: {showModal: jest.fn(), setClipboardData: jest.fn().mockResolvedValue(undefined)}, useDidShow: (callback: ()=>void) => { mockShow=callback } }))
jest.mock('../../../core/api/client', () => ({ apiRequest: jest.fn() }))
jest.mock('../../../components/business/task-sprite/runtime', () => ({ claimLicense: jest.fn(), issueLicense: jest.fn(), connect: jest.fn(), getLicenseStatus: () => mockCurrentLicense, getWorkspaceVersion: () => 1, useSprite: () => ({identity: mockIdentity,authenticated: mockAuthenticated,account:mockAccount,license:mockVisibleLicense}) }))
jest.mock('../../../components/business/task-sprite/inline-sign-in', () => ({ InlineSignIn: 'sign-in' }))
jest.mock('../../../components/business/task-sprite/visuals', () => ({ Mascot: 'mascot', Icon: 'icon' }))
jest.mock('../../../components/business/task-sprite/pet-customizer', () => ({ PetCustomizer: 'pet-customizer' }))
jest.mock('../../../components/business/task-sprite/report-email-settings', () => ({ ReportEmailSettings: 'report-email-settings' }))
jest.mock('../../../components/business/task-sprite/style.css', () => ({}))
jest.mock('../../../components/business/task-sprite/journal.css', () => ({}))
jest.mock('./index.css', () => ({}))
jest.mock('../../../components/business/task-sprite/journal-header', () => ({ JournalHeader: 'header' }))
function render() { mockIndex = 0; return TaskBind() }
function find(node: ReactNode, matches: (element: ReactElement) => boolean): ReactElement {
  if (Array.isArray(node)) { for (const child of node) { try { return find(child, matches) } catch {} } }
  else if (node && typeof node === 'object' && 'props' in node) {
    const element = node as ReactElement
    if (matches(element)) return element
    return find(element.props.children, matches)
  }
  throw new Error('Element missing')
}
beforeEach(() => { jest.clearAllMocks(); mockStates = []; mockIndex = 0; mockAuthenticated = true; mockIdentity = 'ready'; mockAccount = ''; mockVisibleLicense=null; mockCurrentLicense={accountId:'workspace'}; mockShow=undefined; jest.mocked(apiRequest).mockResolvedValue([]) })
test('claims one authorization code and clears the secret after success', async () => {
  let tree = render()
  expect(find(tree,node=>node.type==='header').props.kind).toBe('devices')
  expect(JSON.stringify(tree)).not.toContain('绑定码')
  expect(find(tree, node => node.type === 'input').props.password).toBe(true)
  find(tree, node => node.type === 'input').props.onInput({detail:{value:'TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD'}})
  tree = render()
  await find(tree, node => node.props.children === '激活授权').props.onClick()
  expect(claimLicense).toHaveBeenCalledTimes(1)
  expect(claimLicense).toHaveBeenCalledWith('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')
  expect(find(render(), node => node.type === 'input').props.value).toBe('')
  expect(apiRequest).toHaveBeenCalledWith({url:'/task-sprite/devices'})
})
test('requires explicit WeChat login and retains a failed code for correction', async () => {
  mockAuthenticated = false; mockIdentity = 'failed'
  expect(() => find(render(), node => node.type === 'input')).toThrow('Element missing')
  expect(find(render(), node => node.type === 'sign-in')).toBeDefined()
  mockAuthenticated = true; mockIdentity = 'ready'
  find(render(), node => node.type === 'input').props.onInput({detail:{value:'wrong'}})
  jest.mocked(claimLicense).mockRejectedValueOnce(new Error('HTTP_403'))
  await find(render(), node => node.props.children === '激活授权').props.onClick()
  expect(find(render(), node => node.type === 'input').props.value).toBe('wrong')
  expect(JSON.stringify(render())).toContain('授权未完成')
})

test('repeated activation taps submit only once while the claim is pending', async () => {
  let finish!: () => void
  jest.mocked(claimLicense).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({accountId:'workspace',codeHint:'••••',expiresAt:'2099-01-01',deviceLimit:3,devicesUsed:0}) }))
  find(render(), node => node.type === 'input').props.onInput({detail:{value:'TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD'}})
  const tree = render()
  const first = find(tree, node => node.props.children === '激活授权').props.onClick()
  await find(tree, node => node.props.children === '激活授权').props.onClick()
  expect(claimLicense).toHaveBeenCalledTimes(1)
  finish(); await first
})

test('checking WeChat identity hides authorization input even when a cached token exists', () => {
  mockIdentity='checking'
  expect(() => find(render(), node => node.type === 'input')).toThrow('Element missing')
  expect(find(render(), node => node.type === 'sign-in')).toBeDefined()
})

test('show waits for complete identity and license verification before loading desktop devices', async () => {
  let finish!: ()=>void
  mockCurrentLicense=null
  jest.mocked(connect).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  jest.mocked(apiRequest).mockResolvedValueOnce([{id:'device',name:'Existing desktop',createdAt:'2026-01-01',expiresAt:'2099-01-01'}])
  render();mockShow?.()
  await new Promise(resolve=>setImmediate(resolve))
  expect(apiRequest).not.toHaveBeenCalled()
  mockCurrentLicense={accountId:'workspace'};finish()
  await new Promise(resolve=>setImmediate(resolve))
  expect(apiRequest).toHaveBeenCalledWith({url:'/task-sprite/devices'})
  expect(JSON.stringify(render())).toContain('Existing desktop')
})

test('loading devices does not show activation progress on entry',async()=>{
  let finish!:()=>void
  jest.mocked(connect).mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve}))
  render();mockShow?.()
  const pending=render()
  expect(find(pending,node=>node.type==='input')).toBeDefined()
  expect(find(pending,node=>node.props.children==='激活授权').props.loading).toBe(false)
  finish();await new Promise(resolve=>setImmediate(resolve))
  expect(find(render(),node=>node.props.children==='激活授权').props.loading).toBe(false)
})

test('an active license hides the repeated activation form until changing explicitly',()=>{
  mockVisibleLicense={accountId:'workspace',codeHint:'••••-ABCD',expiresAt:'2099-01-01',devicesUsed:1,deviceLimit:3}
  expect(()=>find(render(),node=>node.type==='input')).toThrow('Element missing')
  expect(JSON.stringify(render())).toContain('当前授权')
  find(render(),node=>node.props.children==='更换授权码').props.onClick()
  find(render(),node=>node.type==='input').props.onInput({detail:{value:'unfinished'}})
  find(render(),node=>node.props.children==='取消更换').props.onClick()
  expect(()=>find(render(),node=>node.type==='input')).toThrow('Element missing')
  find(render(),node=>node.props.children==='更换授权码').props.onClick()
  expect(find(render(),node=>node.type==='input').props.value).toBe('')
})
test('an expired license allows entering a replacement code',()=>{
  mockVisibleLicense={accountId:'workspace',codeHint:'••••-ABCD',expiresAt:'2020-01-01',devicesUsed:1,deviceLimit:3}
  expect(find(render(),node=>node.type==='input')).toBeDefined()
})


test('gets a code for the current WeChat session and lets the user copy it for desktop', async () => {
  const code = 'TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD'
  const license = {accountId:'workspace',codeHint:'ABCD',expiresAt:'2099-01-01',deviceLimit:3,devicesUsed:0}
  jest.mocked(issueLicense).mockImplementationOnce(async () => {
    mockVisibleLicense = license
    return {code,license}
  })
  await find(render(), node => node.props.children === '领取授权码').props.onClick()
  expect(issueLicense).toHaveBeenCalledTimes(1)
  expect(claimLicense).not.toHaveBeenCalled()
  expect(JSON.stringify(render())).toContain(code)
  await find(render(), node => node.props.children === '复制授权码').props.onClick()
  expect(JSON.stringify(render())).toContain('已复制授权码')
  expect(Taro.setClipboardData).toHaveBeenCalledWith({data:code})
  mockAuthenticated=false; mockIdentity='signed-out'
  expect(JSON.stringify(render())).not.toContain(code)
})

test('entering the device page with an active workspace only refreshes devices', async () => {
  mockVisibleLicense = {accountId:'workspace',codeHint:'ABCD',expiresAt:'2099-01-01',deviceLimit:3,devicesUsed:0}
  render()
  mockShow?.()
  await new Promise(resolve=>setImmediate(resolve))
  expect(connect).not.toHaveBeenCalled()
  expect(apiRequest).toHaveBeenCalledWith({url:'/task-sprite/devices'})
})

test('shows report email settings only when an active licensed workspace is connected', () => {
  expect(() => find(render(), node => node.type === 'report-email-settings')).toThrow('Element missing')
  mockAccount = 'workspace'
  mockVisibleLicense = {accountId:'workspace',codeHint:'ABCD',expiresAt:'2099-01-01',deviceLimit:3,devicesUsed:0}
  expect(find(render(), node => node.type === 'report-email-settings').props.account).toBe('workspace')
  mockVisibleLicense = {accountId:'workspace',codeHint:'ABCD',expiresAt:'2020-01-01',deviceLimit:3,devicesUsed:0}
  expect(() => find(render(), node => node.type === 'report-email-settings')).toThrow('Element missing')
})

test('copy failures keep the full code selectable and allow retry and hiding',async()=>{
  const code = 'TS-TEST-ABCD-ABCD-ABCD-ABCD-6281'
  const license = {accountId:'workspace',codeHint:'6281',expiresAt:'2099-01-01',deviceLimit:3,devicesUsed:1}
  mockVisibleLicense = license
  jest.mocked(issueLicense).mockResolvedValueOnce({license,code})
  await find(render(),node=>node.props.children==='查看完整授权码').props.onClick()
  jest.mocked(Taro.setClipboardData).mockRejectedValueOnce({errMsg:'setClipboardData:fail'})
  await find(render(),node=>node.props.children==='复制授权码').props.onClick()
  expect(find(render(),node=>node.props.children===code).props.userSelect).toBe(true)
  expect(JSON.stringify(render())).toContain('复制未成功')
  await find(render(),node=>node.props.children==='重试复制').props.onClick()
  expect(Taro.setClipboardData).toHaveBeenLastCalledWith({data:code})
  expect(JSON.stringify(render())).toContain('已复制授权码')
  find(render(),node=>node.props.children==='收起').props.onClick()
  expect(JSON.stringify(render())).not.toContain(code)
})

test('an undeclared clipboard scope guides users to manual selection without repeated failing writes',async()=>{
  const code = 'TS-TEST-ABCD-ABCD-ABCD-ABCD-6281'
  const license = {accountId:'workspace',codeHint:'6281',expiresAt:'2099-01-01',deviceLimit:3,devicesUsed:1}
  mockVisibleLicense = license
  jest.mocked(issueLicense).mockResolvedValueOnce({license,code})
  await find(render(),node=>node.props.children==='查看完整授权码').props.onClick()
  jest.mocked(Taro.setClipboardData).mockRejectedValueOnce({errMsg:'setClipboardData:fail api scope is not declared in the privacy agreement'})
  await find(render(),node=>node.props.children==='复制授权码').props.onClick()
  expect(JSON.stringify(render())).toContain('请长按上方授权码')
  expect(JSON.stringify(render())).not.toMatch(/已复制授权码|重试复制/)
  expect(find(render(),node=>node.props.children===code).props.userSelect).toBe(true)
})

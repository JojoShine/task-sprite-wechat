import type { ReactElement, ReactNode } from 'react'
import { ReportEmailSettings, isValidReportEmailAddress } from './report-email-settings'
import { apiRequest } from '../../../core/api/client'

let mockStates: unknown[] = []
let mockRefs: Array<{ current: unknown }> = []
let mockStateIndex = 0
let mockRefIndex = 0
let mockEffectRan = false
let mockShow: (() => void) | undefined

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useEffect: (callback: () => void | (() => void)) => {
    if (!mockEffectRan) {
      mockEffectRan = true
      callback()
    }
  },
  useRef: (initial: unknown) => {
    const idx = mockRefIndex++
    if (!(idx in mockRefs)) mockRefs[idx] = { current: initial }
    return mockRefs[idx]
  },
  useState: (initial: unknown) => {
    const idx = mockStateIndex++
    if (!(idx in mockStates)) mockStates[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [
      mockStates[idx],
      (next: unknown) => {
        mockStates[idx] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(mockStates[idx]) : next
      }
    ]
  }
}))

jest.mock('@tarojs/taro', () => ({
  __esModule: true,
  useDidShow: (callback: () => void) => { mockShow = callback }
}))
jest.mock('@tarojs/components', () => ({ Button: 'button', Input: 'input', Text: 'span', View: 'div' }))
jest.mock('../../../core/api/client', () => ({ apiRequest: jest.fn() }))
jest.mock('./runtime', () => ({ getWorkspaceVersion: () => 1 }))
jest.mock('./report-email-settings.css', () => ({}))

function render(account = 'workspace-1') {
  mockStateIndex = 0
  mockRefIndex = 0
  return ReportEmailSettings({ account })
}

function find(node: ReactNode, matches: (element: ReactElement) => boolean): ReactElement {
  if (Array.isArray(node)) {
    for (const child of node) {
      try { return find(child, matches) } catch {}
    }
  } else if (node && typeof node === 'object' && 'props' in node) {
    const element = node as ReactElement
    if (matches(element)) return element
    return find(element.props.children, matches)
  }
  throw new Error('Element missing')
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve))
}

beforeEach(() => {
  jest.clearAllMocks()
  mockStates = []
  mockRefs = []
  mockStateIndex = 0
  mockRefIndex = 0
  mockEffectRan = false
  mockShow = undefined
})

test('validates email address formats cleanly', () => {
  expect(isValidReportEmailAddress('alice@example.com')).toBe(true)
  expect(isValidReportEmailAddress('alice.team+report@sub.example.co')).toBe(true)
  expect(isValidReportEmailAddress('')).toBe(false)
  expect(isValidReportEmailAddress('invalid')).toBe(false)
  expect(isValidReportEmailAddress('a@localhost')).toBe(false)
  expect(isValidReportEmailAddress('a..b@example.com')).toBe(false)
})

test('loads existing report email, validates invalid input, saves updates, and clears to stop receiving', async () => {
  jest.mocked(apiRequest).mockResolvedValueOnce({ reportEmail: 'saved@example.com', updatedAt: '2026-12-01T00:00:00.000Z' })

  render('workspace-1')
  await flush()

  let tree = render('workspace-1')
  expect(apiRequest).toHaveBeenCalledWith({
    url: '/task-sprite/report-email',
    header: { 'X-Task-Sprite-Account': 'workspace-1' }
  })
  const text = JSON.stringify(tree)
  expect(text).toContain('汇报邮箱')
  expect(text).toContain('按北京时间自动发送周报、月报、年报')
  expect(text).toContain('当前接收邮箱：saved@example.com')
  expect(find(tree, node => node.type === 'input').props.value).toBe('saved@example.com')
  expect(mockShow).toBeDefined()

  // Invalid format blocks submit without calling PATCH
  find(tree, node => node.type === 'input').props.onInput({ detail: { value: 'not-an-email' } })
  tree = render('workspace-1')
  await find(tree, node => node.props.children === '保存邮箱').props.onClick()
  expect(apiRequest).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(render('workspace-1'))).toContain('请输入正确的邮箱地址')

  // Save valid updated email (trimmed & lowercased)
  jest.mocked(apiRequest).mockResolvedValueOnce({ reportEmail: 'next@example.com', updatedAt: '2026-12-02T00:00:00.000Z' })
  find(render('workspace-1'), node => node.type === 'input').props.onInput({ detail: { value: '  Next@Example.COM  ' } })
  await find(render('workspace-1'), node => node.props.children === '保存邮箱').props.onClick()
  expect(apiRequest).toHaveBeenLastCalledWith({
    url: '/task-sprite/report-email',
    method: 'PATCH',
    header: { 'X-Task-Sprite-Account': 'workspace-1' },
    data: { reportEmail: 'next@example.com' }
  })
  expect(JSON.stringify(render('workspace-1'))).toContain('当前接收邮箱：next@example.com')
  expect(JSON.stringify(render('workspace-1'))).toContain('汇报邮箱已保存')

  // Clear email by saving whitespace -> sends reportEmail: null
  jest.mocked(apiRequest).mockResolvedValueOnce({ reportEmail: null, updatedAt: '2026-12-02T01:00:00.000Z' })
  find(render('workspace-1'), node => node.type === 'input').props.onInput({ detail: { value: '   ' } })
  await find(render('workspace-1'), node => node.props.children === '保存邮箱').props.onClick()
  expect(apiRequest).toHaveBeenLastCalledWith({
    url: '/task-sprite/report-email',
    method: 'PATCH',
    header: { 'X-Task-Sprite-Account': 'workspace-1' },
    data: { reportEmail: null }
  })
  expect(JSON.stringify(render('workspace-1'))).toContain('已清空汇报邮箱，将停止接收自动汇报邮件。')
  expect(JSON.stringify(render('workspace-1'))).toContain('当前未设置汇报邮箱')
})

test('clears saved email directly via 清空并停收 button and shows network error feedback', async () => {
  jest.mocked(apiRequest).mockResolvedValueOnce({ reportEmail: 'owner@example.com', updatedAt: '2026-12-01T00:00:00.000Z' })
  render('workspace-2')
  await flush()

  jest.mocked(apiRequest).mockRejectedValueOnce(new Error('HTTP_429'))
  await find(render('workspace-2'), node => node.props.children === '清空并停收').props.onClick()
  expect(JSON.stringify(render('workspace-2'))).toContain('操作过于频繁')

  jest.mocked(apiRequest).mockResolvedValueOnce({ reportEmail: null, updatedAt: '2026-12-02T02:00:00.000Z' })
  await find(render('workspace-2'), node => node.props.children === '清空并停收').props.onClick()
  expect(apiRequest).toHaveBeenLastCalledWith({
    url: '/task-sprite/report-email',
    method: 'PATCH',
    header: { 'X-Task-Sprite-Account': 'workspace-2' },
    data: { reportEmail: null }
  })
  expect(JSON.stringify(render('workspace-2'))).toContain('已清空汇报邮箱，将停止接收自动汇报邮件。')
})

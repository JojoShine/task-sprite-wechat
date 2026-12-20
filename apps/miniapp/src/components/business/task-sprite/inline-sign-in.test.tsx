import type { ReactElement } from 'react'
import { InlineSignIn } from './inline-sign-in'
import { retryWechatIdentity } from './runtime'

const mockSetState = jest.fn()
jest.mock('react', () => ({ ...jest.requireActual('react'), useState: (value: unknown) => [value, mockSetState], useRef: (value: unknown) => ({ current: value }) }))
jest.mock('@tarojs/components', () => ({ Button: 'button', Text: 'span', View: 'div' }))
jest.mock('@tarojs/taro', () => ({ __esModule: true, default: { navigateTo: jest.fn() } }))
jest.mock('./runtime', () => ({ retryWechatIdentity: jest.fn(), useSprite: () => ({identity:'failed'}) }))
function button(element: ReactElement): ReactElement { return element.props.children[0] }
beforeEach(() => { jest.clearAllMocks(); jest.mocked(retryWechatIdentity).mockResolvedValue(true) })
test('a single explicit tap signs in on the current page and reconnects tasks', async () => {
  const onSuccess = jest.fn()
  const tree = InlineSignIn({ onSuccess })
  expect(retryWechatIdentity).not.toHaveBeenCalled()
  expect(JSON.stringify(tree)).toContain('仅使用微信身份标识，不获取手机号')
  expect(JSON.stringify(tree)).not.toContain('登录即表示同意')
  expect(button(tree).props.openType).toBeUndefined()
  await button(tree).props.onClick()
  expect(retryWechatIdentity).toHaveBeenCalledTimes(1)
  expect(onSuccess).toHaveBeenCalledTimes(1)
})
test('duplicate taps share one login; a failed login preserves data and allows retry', async () => {
  let reject!: (error: Error) => void
  jest.mocked(retryWechatIdentity).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  const tree = InlineSignIn({})
  const first = button(tree).props.onClick()
  await button(tree).props.onClick()
  expect(retryWechatIdentity).toHaveBeenCalledTimes(1)
  reject(new Error('offline'))
  await first
  expect(mockSetState).toHaveBeenCalledWith('登录失败，请重试。')
  jest.mocked(retryWechatIdentity).mockResolvedValueOnce(true)
  await button(tree).props.onClick()
  expect(retryWechatIdentity).toHaveBeenCalledTimes(2)
  expect(mockSetState).toHaveBeenCalledWith(false)
})

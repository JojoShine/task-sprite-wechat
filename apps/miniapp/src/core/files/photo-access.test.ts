import Taro from '@tarojs/taro'
import { apiRequest } from '../api/client'
import { selectAndUploadPetPhoto } from './runtime'

jest.mock('../api/client', () => ({ apiRequest: jest.fn() }))
jest.mock('@tarojs/taro', () => ({
  __esModule: true,
  default: {
    canIUse: jest.fn(), getPrivacySetting: jest.fn(), chooseMedia: jest.fn(), chooseImage: jest.fn(),
    getImageInfo: jest.fn(), getFileInfo: jest.fn(), uploadFile: jest.fn()
  }
}))

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(Taro.canIUse).mockReturnValue(true)
  jest.mocked(Taro.getPrivacySetting).mockImplementation(options => {
    options?.success?.({ needAuthorization: false, privacyContractName: 'Task Sprite', errMsg: 'getPrivacySetting:ok' })
  })
})

test('opens the native photo picker and identifies a temporary photo without a filename extension', async () => {
  const path = 'wxfile://temporary/photo'
  jest.mocked(Taro.chooseMedia).mockResolvedValue({ tempFiles: [{ tempFilePath: path }] } as never)
  jest.mocked(Taro.getImageInfo).mockResolvedValue({ type: 'png' } as never)
  jest.mocked(Taro.getFileInfo).mockResolvedValue({ size: 7200 } as never)
  jest.mocked(Taro.uploadFile).mockResolvedValue({ statusCode: 200 } as never)
  jest.mocked(apiRequest).mockResolvedValueOnce({ uploadId: 'photo-id', url: 'https://example.test/oss', fields: {} })
    .mockResolvedValueOnce({ id: 'photo-id', contentType: 'image/png', size: 7200 })
  expect(await selectAndUploadPetPhoto()).toMatchObject({ id: 'photo-id', contentType: 'image/png' })
  expect(Taro.chooseMedia).toHaveBeenCalledWith(expect.objectContaining({ mediaType: ['image'] }))
  expect(Taro.chooseImage).not.toHaveBeenCalled()
})

test.each([
  [{ errno: 112 }, 'undeclared'],
  [{ errMsg: 'chooseMedia:fail privacy permission is not authorized' }, 'privacy'],
  [{ errMsg: 'chooseMedia:fail auth deny' }, 'permission']
])('reports a privacy or system permission failure without another picker or upload (%s)', async (error, stage) => {
  jest.mocked(Taro.chooseMedia).mockRejectedValue(error)
  await expect(selectAndUploadPetPhoto()).rejects.toMatchObject({ stage })
  expect(Taro.chooseImage).not.toHaveBeenCalled()
  expect(Taro.uploadFile).not.toHaveBeenCalled()
})

test('waits for privacy consent before opening the picker', async () => {
  jest.mocked(Taro.getPrivacySetting).mockImplementation(options => {
    options?.success?.({ needAuthorization: true, privacyContractName: 'Task Sprite', errMsg: 'getPrivacySetting:ok' })
  })
  await expect(selectAndUploadPetPhoto()).rejects.toMatchObject({ stage: 'privacy' })
  expect(Taro.chooseMedia).not.toHaveBeenCalled()
  expect(apiRequest).not.toHaveBeenCalled()
})

import Taro from '@tarojs/taro'
import { createSessionClient, type RequestOptions, type Response } from '../session/auth'
import { sessionStorage } from '../session/storage'

const baseUrl = process.env.TARO_APP_API_BASE_URL!

const client = createSessionClient({
  storage: sessionStorage,
  async getCode() {
    const result = await Taro.login()
    return result.code
  },
  async request<T>(options: RequestOptions): Promise<Response<T>> {
    const task = Taro.request<T>({
      url: `${baseUrl}${options.url}`,
      method: options.method,
      timeout: options.timeout,
      data: options.data,
      header: options.header
    })
    options.registerCancel?.(() => task.abort())
    const result = await task
    return { statusCode: result.statusCode, data: result.data, header: result.header }
  }
})

export const apiRequest = client.apiRequest
export const loginWithWeChat = client.loginWithWeChat
export const refreshSession = client.refreshSession
export const logout = client.logout

export const prepareSession = client.prepareSession

export const ensureWechatSession = client.ensureWechatSession

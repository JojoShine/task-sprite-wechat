import Taro, { useLaunch, useDidShow, useDidHide, usePageNotFound } from '@tarojs/taro'
import { startWechatIdentity, showCloudSync, hideCloudSync, recoverCloudSync } from './components/business/task-sprite/runtime'
import { TASK_LIST_PATH, TASK_REPORT_SHARE_PATH } from './core/navigation/routes'
import type { PropsWithChildren } from 'react'

let readingShare = false
const isShare = (path?:string) => path?.replace(/^\//,'') === TASK_REPORT_SHARE_PATH.slice(1)

export default function App({ children }: PropsWithChildren): JSX.Element {
  useLaunch(options => {
    readingShare = isShare(options.path)
    if (!readingShare) void startWechatIdentity()
    Taro.onNetworkStatusChange(event => { if (event.isConnected) recoverCloudSync() })
  })
  usePageNotFound(() => { void Taro.reLaunch({ url: TASK_LIST_PATH }) })
  useDidShow(options => {
    const wasReading = readingShare
    if (options?.path) readingShare = isShare(options.path)
    if (readingShare) { hideCloudSync(); return }
    showCloudSync()
    if (wasReading) void startWechatIdentity()
  })
  useDidHide(hideCloudSync)
  return <>{children}</>
}

import { useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { Button, Text, View } from '@tarojs/components'
import { TASK_PRIVACY_PATH } from '../../../core/navigation/routes'
import { retryWechatIdentity, useSprite } from './runtime'

export function InlineSignIn({ onSuccess }: { onSuccess?: () => void | Promise<void> }): JSX.Element {
  const { identity } = useSprite()
  const pending = useRef(false)
  const checking = identity === 'checking'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function signIn(): Promise<void> {
    if (pending.current || checking) return
    pending.current = true
    setBusy(true); setError('')
    try {
      if (await retryWechatIdentity()) await onSuccess?.()
      else setError('登录失败，请重试。')
    } catch {
      setError('登录失败，请重试。')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <View className='sprite-inline-sign-in'>
    <Button className='sprite-primary sprite-sign-in-button' loading={busy || checking} disabled={busy || checking} onClick={signIn}>{busy || checking ? '正在识别微信身份…' : '重试微信登录'}</Button>
    <View className='sprite-sign-in-consent'><Text>仅使用微信身份标识，不获取手机号</Text><Text className='sprite-consent-link' onClick={() => void Taro.navigateTo({ url: TASK_PRIVACY_PATH })}>服务协议与隐私说明</Text></View>
    {error ? <Text className='sprite-message'>{error}</Text> : null}
  </View>
}

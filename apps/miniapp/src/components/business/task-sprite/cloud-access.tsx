import Taro from '@tarojs/taro'
import { Button, Text, View } from '@tarojs/components'
import { TASK_BIND_PATH } from '../../../core/navigation/routes'
import { useSprite } from './runtime'
import { InlineSignIn } from './inline-sign-in'
export function CloudAccess(): JSX.Element {
  const { identity, license } = useSprite()
  return <View className='sprite-cloud-access'>{identity !== 'ready' ? <><Text>{identity === 'checking' ? '正在识别微信身份…' : '请重试微信身份识别，完成后再关联授权码。'}</Text><InlineSignIn/></> : <><Text>{license ? '当前云同步授权不可用，请查看授权信息。' : '领取你的授权码，自动开启任务云同步。'}</Text><Button className='sprite-primary sprite-save' onClick={() => void Taro.navigateTo({url:TASK_BIND_PATH})}>{license ? '授权与设备' : '领取授权码'}</Button><Text className='sprite-muted'>小程序不占电脑设备名额。</Text></>}</View>
}

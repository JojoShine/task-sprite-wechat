import Taro, { useRouter } from '@tarojs/taro'
import { Text, View } from '@tarojs/components'
import { safeReturnTarget } from '../../core/navigation/guard'
import { Mascot } from '../../components/business/task-sprite/visuals'
import { InlineSignIn } from '../../components/business/task-sprite/inline-sign-in'
import '../../components/business/task-sprite/style.css'

export default function Login(): JSX.Element {
  const router = useRouter()
  return <View className='sprite-page'>
    <View className='sprite-brand'><Mascot kind='ghost' width={40}/><View><Text className='sprite-brand-name'>Task Sprite</Text><Text className='sprite-caption'>手机与桌面，接着做。</Text></View></View>
    <View className='sprite-heading'><Text className='sprite-title'>登录，让任务接着走。</Text><Text className='sprite-description'>微信登录后，输入与桌宠相同的授权码，即可开启工作区云同步。</Text></View>
    <InlineSignIn onSuccess={async () => { await Taro.redirectTo({ url: safeReturnTarget(router.params.returnTo) }) }}/>
    <Text className='sprite-muted'>使用微信账号标识，无需手机号。</Text>
    <Text className='sprite-footer-credit'>Powered by TBTParent</Text>
  </View>
}

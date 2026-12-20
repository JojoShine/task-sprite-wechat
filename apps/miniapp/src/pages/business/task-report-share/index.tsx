import { useEffect, useState } from 'react'
import Taro, { useDidHide, useDidShow, useRouter } from '@tarojs/taro'
import { Button, Text, View } from '@tarojs/components'
import type { SharedReport } from '@template/contracts'
import { JournalHeader } from '../../../components/business/task-sprite/journal-header'
import { ReportDocument } from '../../../components/business/task-sprite/report-sharing'
import { useHideHomeButton } from '../../../components/business/task-sprite/use-hide-home-button'
import '../../../components/business/task-sprite/style.css'
import '../../../components/business/task-sprite/journal.css'

export default function SharedReportPage(): JSX.Element {
  useHideHomeButton()
  const token = useRouter().params.token
  const [visible,setVisible] = useState(true)
  const [attempt,retry] = useState(0)
  const [state,setState] = useState<SharedReport|'loading'|'unavailable'|'failed'>('loading')
  useDidShow(()=>setVisible(true))
  useDidHide(()=>{ setVisible(false); setState('loading') })
  useEffect(()=>{
    if (!visible) return
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) { setState('unavailable'); return }
    setState('loading')
    let active = true
    let timer:ReturnType<typeof setTimeout> | undefined
    const request = Taro.request<SharedReport>({
      url:process.env.TARO_APP_API_BASE_URL+'/task-sprite/report-shares/read',
      method:'POST', data:{token}, timeout:15000
    })
    request.then(({statusCode,data})=>{
      if (!active) return
      if (statusCode!==200) { setState(statusCode===404?'unavailable':'failed'); return }
      setState(data)
      if (data.expiresAt) {
        const delay = Date.parse(data.expiresAt)-Date.now()
        if (delay<=2147483647) timer = setTimeout(()=>setState('unavailable'),Math.max(0,delay))
        else timer = setTimeout(()=>retry(n=>n+1),2147483647)
      }
    }).catch(()=>{if(active) setState('failed')})
    return ()=>{active=false;clearTimeout(timer);request.abort()}
  },[visible,attempt,token])
  return <View className='sprite-page journal-page shared-page'>
    <JournalHeader kind='shared'/>
    {typeof state==='object'?<ReportDocument report={state}/>:<View className='shared-message'>
      <Text>{state==='loading'?'正在打开汇报…':state==='unavailable'?'分享已过期、已撤销或不存在。':'暂时无法打开，请检查网络。'}</Text>
      {state==='failed'?<Button className='sprite-link' onClick={()=>retry(n=>n+1)}>重新加载</Button>:null}
    </View>}
    <Text className='sprite-footer-credit'>来自 Task Sprite</Text>
  </View>
}
